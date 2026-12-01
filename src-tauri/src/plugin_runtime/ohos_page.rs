use super::*;
use napi_derive_ohos::napi;
use napi_ohos::bindgen_prelude::Uint8Array;
use serde_json::json;
use std::sync::LazyLock;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tokio::sync::{Semaphore, mpsc};

const COMMAND_TIMEOUT: Duration = Duration::from_secs(4);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_ASSET_BYTES: usize = 16 * 1024 * 1024;
const MAX_SCRIPT_BYTES: usize = 8 * 1024 * 1024;

static DOCUMENTS: LazyLock<Mutex<HashMap<String, Arc<HostedDocument>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

struct Bridge(PluginHandle<tauri::Wry>);

struct HostedDocument {
    document: NativeDocument,
    pending: Semaphore,
    ready: AtomicBool,
}

pub(crate) fn init() -> TauriPlugin<tauri::Wry> {
    Builder::new("extension-page")
        .setup(|app, api| {
            app.manage(Bridge(api.register_ohos_plugin()?));
            Ok(())
        })
        .build()
}

pub(super) struct Surface {
    label: String,
    control: mpsc::Sender<Value>,
}

impl Surface {
    pub(super) fn open(document: NativeDocument) -> Result<Self, PluginFailure> {
        let label = document.label.clone();
        let hosted = Arc::new(HostedDocument {
            document,
            pending: Semaphore::new(8),
            ready: AtomicBool::new(false),
        });
        {
            let mut documents = DOCUMENTS.lock().map_err(|_| layout_error())?;
            if documents.len() >= 16 || documents.contains_key(&label) {
                return Err(PluginFailure::new("busy", "打开的插件页面过多"));
            }
            documents.insert(label.clone(), hosted.clone());
        }
        let (control, operations) = mpsc::channel(32);
        tauri::async_runtime::spawn(run_control(hosted, operations));
        Ok(Self { label, control })
    }

    fn send(&self, value: Value) -> Result<(), ()> {
        self.control.try_send(value).map_err(|_| ())
    }

    pub(super) fn place(&self, layout: PageLayout) -> Result<(), ()> {
        let position = layout.bounds.position.to_physical::<i32>(1.0);
        let size = layout.bounds.size.to_physical::<u32>(1.0);
        self.send(json!({
            "operation": "layout", "left": position.x, "top": position.y,
            "width": size.width, "exposedWidth": layout.visible_width, "height": size.height
        }))
    }

    pub(super) fn set_visible(&self, visible: bool) -> Result<(), ()> {
        self.send(json!({"operation": "visible", "visible": visible}))
    }

    pub(super) fn focus(&self) -> Result<(), ()> {
        self.send(json!({"operation": "focus"}))
    }

    pub(super) fn evaluate_script(&self, script: &str) -> Result<(), ()> {
        if script.len() > MAX_SCRIPT_BYTES {
            return Err(());
        }
        self.send(json!({"operation": "evaluate", "script": script}))
    }
}

impl Drop for Surface {
    fn drop(&mut self) {
        if let Ok(mut documents) = DOCUMENTS.lock() {
            documents.remove(&self.label);
        }
    }
}

async fn send_command(document: &NativeDocument, mut payload: Value) -> bool {
    payload["label"] = json!(document.label);
    let native = document.app.state::<Bridge>();
    matches!(
        tokio::time::timeout(
            COMMAND_TIMEOUT,
            native
                .0
                .run_mobile_plugin_async::<Value>("pageControl", payload),
        )
        .await,
        Ok(Ok(_))
    )
}

async fn run_control(hosted: Arc<HostedDocument>, mut operations: mpsc::Receiver<Value>) {
    let document = &hosted.document;
    let opened = send_command(
        document,
        json!({"operation": "open", "entry": document.url, "initialization": document.initialization}),
    ).await;
    if opened {
        let startup = tokio::time::sleep(STARTUP_TIMEOUT);
        tokio::pin!(startup);
        let mut startup_checked = false;
        loop {
            let request = tokio::select! {
                request = operations.recv() => request,
                _ = &mut startup, if !startup_checked => {
                    if !hosted.ready.load(Ordering::Acquire) { break; }
                    startup_checked = true;
                    continue;
                }
            };
            let Some(request) = request else { break };
            if document.session.closed.load(Ordering::Acquire)
                || !send_command(document, request).await
            {
                break;
            }
        }
    }
    native_page_lost(document).await;
    let _ = send_command(document, json!({"operation": "close"})).await;
}

fn lookup(label: &str) -> Option<Arc<HostedDocument>> {
    let page = DOCUMENTS.lock().ok()?.get(label)?.clone();
    (!page.document.session.closed.load(Ordering::Acquire)).then_some(page)
}

#[napi(object)]
pub struct ExtensionHeader {
    pub header_key: String,
    pub header_value: String,
}

#[napi(object)]
pub struct ExtensionAsset {
    pub mime: String,
    pub headers: Vec<ExtensionHeader>,
    pub bytes: Uint8Array,
}

// Called only by the native ArkUI component. The page's proxy exposes no
// filesystem reads. Bounds and origins are checked again before reading bytes.
#[napi]
pub async fn bilimusic_extension_asset(
    label: String,
    uri: String,
    main_frame: bool,
) -> Option<ExtensionAsset> {
    let hosted = lookup(&label)?;
    let document = &hosted.document;
    if uri.len() > 2048 || main_frame && uri != document.url {
        return None;
    }
    let _permit = hosted.pending.try_acquire().ok()?;
    let request = Request::builder().uri(uri).body(vec![]).ok()?;
    let asset = resource(&document.origins, &document.assets, request);
    if asset.status() != StatusCode::OK
        || asset.body().len() > MAX_ASSET_BYTES
        || document.session.closed.load(Ordering::Acquire)
    {
        return None;
    }
    Some(ExtensionAsset {
        mime: asset
            .headers()
            .get("content-type")?
            .to_str()
            .ok()?
            .to_owned(),
        headers: asset
            .headers()
            .iter()
            .filter_map(|(key, value)| {
                Some(ExtensionHeader {
                    header_key: key.as_str().into(),
                    header_value: value.to_str().ok()?.into(),
                })
            })
            .collect(),
        bytes: asset.into_body().into_owned().into(),
    })
}

#[napi]
pub fn bilimusic_extension_event(label: String, kind: String, frame: String, data: String) {
    let Some(hosted) = lookup(&label) else { return };
    let document = &hosted.document;
    match kind.as_str() {
        "ready" if frame == document.url => {
            hosted.ready.store(true, Ordering::Release);
            page_ready(&document.app, label);
        }
        "message" if frame == document.url && data.len() <= FRAME_LIMIT / 2 => handle_incoming(
            &document.app,
            &label,
            &document.session,
            &document.callback,
            &document.token,
            &data,
        ),
        "lost" => {
            tauri::async_runtime::spawn(async move { native_page_lost(&hosted.document).await });
        }
        _ => {}
    }
}
