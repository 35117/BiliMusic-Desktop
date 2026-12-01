import { webview } from '@kit.ArkWeb';
import { ComponentContent, UIContext } from '@kit.ArkUI';
import native from 'libbilimusic_lib.so';

interface BridgeRequest {
  id: number;
  plugin: string;
  command: string;
  payload: string;
}

interface PageCommand {
  operation: string;
  label: string;
  entry?: string;
  initialization?: string;
  left?: number;
  top?: number;
  width?: number;
  exposedWidth?: number;
  height?: number;
  visible?: boolean;
  script?: string;
}

class PluginDocument {
  readonly label: string;
  readonly entry: string;
  readonly controller: webview.WebviewController = new webview.WebviewController();
  readonly scripts: ScriptItem[];
  private started: boolean = false;
  private alive: boolean = true;

  constructor(label: string, entry: string, initialization: string) {
    this.label = label;
    this.entry = entry;
    const origin = entry.substring(0, entry.indexOf('/', 'https://'.length));
    this.scripts = [{
      script: 'if (window === window.top && location.href === ' + JSON.stringify(entry) + ') {' + initialization + '\n}',
      scriptRules: [origin]
    }];
  }

  attach(): void {
    if (this.alive && !this.started) {
      this.started = true;
      this.controller.loadUrl(this.entry);
    }
  }

  postMessage(message: string): void {
    if (!this.alive || message.length > 2 * 1024 * 1024) return;
    const frame = this.controller.getLastJavascriptProxyCallingFrameUrl();
    if (frame === this.entry) native.bilimusicExtensionEvent(this.label, 'message', frame, message);
  }

  intercept(request: WebResourceRequest): WebResourceResponse {
    const response = new WebResourceResponse();
    const url = request.getRequestUrl();
    if (!this.alive || request.getRequestMethod() !== 'GET' ||
      (request.isMainFrame() && url !== this.entry)) {
      this.reject(response);
      return response;
    }
    response.setResponseIsReady(false);
    native.bilimusicExtensionAsset(this.label, url, request.isMainFrame()).then(asset => {
      if (!this.alive || !asset) {
        this.reject(response);
        return;
      }
      response.setResponseCode(200);
      response.setReasonMessage('OK');
      response.setResponseHeader(asset.headers);
      const separator = asset.mime.indexOf(';');
      response.setResponseMimeType(separator < 0 ? asset.mime : asset.mime.substring(0, separator));
      if (separator >= 0) response.setResponseEncoding('UTF-8');
      const bytes = asset.bytes;
      response.setResponseData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      response.setResponseIsReady(true);
    }, () => this.reject(response));
    return response;
  }

  private reject(response: WebResourceResponse): void {
    response.setResponseCode(404);
    response.setReasonMessage('Not Found');
    response.setResponseMimeType('text/plain');
    response.setResponseData('');
    response.setResponseIsReady(true);
  }

  ready(url: string): void {
    if (this.alive && url === this.entry) native.bilimusicExtensionEvent(this.label, 'ready', url, '');
  }

  lost(): void {
    if (this.alive) native.bilimusicExtensionEvent(this.label, 'lost', '', '');
  }

  close(): void {
    this.alive = false;
    try {
      this.controller.deleteJavaScriptRegister('__BiliMusicNativeView');
      this.controller.stop();
    } catch (_) {
      // The renderer can already be detached.
    }
  }
}

class PagePlacement {
  readonly document: PluginDocument;
  left: number = 0;
  top: number = 0;
  width: number = 1;
  exposedWidth: number = 1;
  height: number = 1;
  visible: boolean = false;

  constructor(document: PluginDocument) {
    this.document = document;
  }
}

@Builder
function pluginContent(placement: PagePlacement) {
  Stack({ alignContent: Alignment.TopStart }) {
    Web({
      src: '',
      controller: placement.document.controller,
      incognitoMode: true,
      sharedRenderProcessToken: placement.document.label
    })
      .width(placement.width)
      .height(placement.height)
      .javaScriptAccess(true)
      .domStorageAccess(false)
      .databaseAccess(false)
      .fileAccess(false)
      .geolocationAccess(false)
      .mixedMode(MixedMode.None)
      .blockNetwork(true)
      .multiWindowAccess(false)
      .javaScriptProxy({
        object: placement.document,
        name: '__BiliMusicNativeView',
        methodList: ['postMessage'],
        controller: placement.document.controller
      })
      .runJavaScriptOnDocumentStart(placement.document.scripts)
      .onControllerAttached(() => placement.document.attach())
      .onLoadIntercept(event => event.data.getRequestUrl() !== placement.document.entry)
      .onInterceptRequest(event => placement.document.intercept(event.request))
      .onPageEnd(event => placement.document.ready(event.url))
      .onRenderExited(() => placement.document.lost())
      .onPermissionRequest(event => event.request.deny())
      .onWindowNew(event => event.handler.setWebController(null))
      .onShowFileSelector(event => {
        event.result.handleFileList([]);
        return true;
      })
      .onAlert(event => { event.result.handleCancel(); return true; })
      .onConfirm(event => { event.result.handleCancel(); return true; })
      .onPrompt(event => { event.result.handleCancel(); return true; })
  }
  .width(placement.exposedWidth)
  .height(placement.height)
  .clip(true)
  .position({ x: placement.left, y: placement.top })
  .visibility(placement.visible ? Visibility.Visible : Visibility.Hidden)
  .hitTestBehavior(placement.visible ? HitTestMode.Default : HitTestMode.None);
}

const contentBuilder = wrapBuilder(pluginContent);

class Page {
  readonly placement: PagePlacement;
  readonly content: ComponentContent<PagePlacement>;

  constructor(placement: PagePlacement, content: ComponentContent<PagePlacement>) {
    this.placement = placement;
    this.content = content;
  }
}

export class PluginPages {
  private ui?: UIContext;
  private readonly pages: Map<string, Page> = new Map();

  private canIsolate(): boolean {
    try {
      if (webview.WebviewController.getRenderProcessMode() !== webview.RenderProcessMode.MULTIPLE) {
        webview.WebviewController.setRenderProcessMode(webview.RenderProcessMode.MULTIPLE);
      }
      return webview.WebviewController.getRenderProcessMode() === webview.RenderProcessMode.MULTIPLE;
    } catch (_) {
      return false;
    }
  }

  setWindow(ui: UIContext): void {
    this.close();
    this.ui = ui;
  }

  dispatch(raw: string): boolean {
    const request = JSON.parse(raw) as BridgeRequest;
    if (request.plugin !== 'extension-page') return false;
    let accepted = false;
    try {
      accepted = request.command === 'pageControl' && this.control(JSON.parse(request.payload) as PageCommand);
    } catch (_) {}
    native.tauriOhosPluginResponse(request.id, accepted, accepted ? '{}' : '"插件页面容器不可用"');
    return true;
  }

  private control(command: PageCommand): boolean {
    const ui = this.ui;
    if (!ui || !/^plugin-page-[a-f0-9]{32}$/.test(command.label)) return false;
    if (command.operation === 'open') {
      const entry = command.entry;
      const script = command.initialization;
      if (!entry?.startsWith('https://bilimusic-extension.' + command.label + '.localhost/') ||
        !script || script.length > 32768 || this.pages.size >= 16 || this.pages.has(command.label) || !this.canIsolate()) return false;
      const placement = new PagePlacement(new PluginDocument(command.label, entry, script));
      const content = new ComponentContent(ui, contentBuilder, placement);
      try {
        ui.getOverlayManager().addComponentContent(content);
        this.pages.set(command.label, new Page(placement, content));
      } catch (_) {
        placement.document.close();
        content.dispose();
        return false;
      }
      return true;
    }

    const page = this.pages.get(command.label);
    if (command.operation === 'close') {
      if (page) this.closePage(page, command.label);
      return true;
    }
    if (!page) return false;
    const placement = page.placement;
    switch (command.operation) {
      case 'layout':
        placement.left = ui.px2vp(command.left ?? 0);
        placement.top = ui.px2vp(command.top ?? 0);
        placement.width = ui.px2vp(command.width ?? 1);
        placement.exposedWidth = ui.px2vp(command.exposedWidth ?? 1);
        placement.height = ui.px2vp(command.height ?? 1);
        page.content.update(placement);
        return true;
      case 'visible':
        placement.visible = command.visible === true;
        page.content.update(placement);
        return true;
      case 'focus':
        placement.document.controller.requestFocus();
        return true;
      case 'evaluate':
        if (command.script === undefined || command.script.length > 8 * 1024 * 1024) return false;
        placement.document.controller.runJavaScript(command.script).catch(() => placement.document.lost());
        return true;
      default:
        return false;
    }
  }

  private closePage(page: Page, label: string): void {
    this.pages.delete(label);
    page.placement.document.close();
    try {
      this.ui?.getOverlayManager().removeComponentContent(page.content);
    } finally {
      page.content.dispose();
    }
  }

  close(): void {
    for (const entry of this.pages.entries()) {
      try { this.closePage(entry[1], entry[0]); } catch (_) {}
    }
    this.ui = undefined;
  }
}
