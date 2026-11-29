use super::*;
use axum::{
    Json,
    routing::{get, post},
};
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Default)]
struct Statistics {
    receipts: HashSet<String>,
    delivery_attempts: Vec<Vec<String>>,
    counts: HashMap<String, u64>,
    lose_first_receipt_ack: bool,
    reject_rating: bool,
    submitted_ratings: Vec<Value>,
    ratings: HashMap<(String, String), u64>,
}

struct StatisticsHost {
    url: Url,
    data: Arc<SyncMutex<Statistics>>,
    task: JoinHandle<()>,
}

fn ratings(data: &Statistics) -> HashMap<String, Value> {
    let mut buckets = HashMap::new();
    for ((id, _), score) in &data.ratings {
        let (total, count) = buckets.entry(id.clone()).or_insert((0, 0));
        *total += score;
        *count += 1;
    }
    buckets
        .into_iter()
        .map(|(id, (total, count))| {
            (
                id,
                json!({"average": total as f64 / f64::from(count), "count": count}),
            )
        })
        .collect()
}

impl StatisticsHost {
    async fn start(initial: Statistics) -> Self {
        async fn totals(State(data): State<Arc<SyncMutex<Statistics>>>) -> Json<Value> {
            let data = data.lock().unwrap();
            Json(json!({"counts": data.counts, "ratings": ratings(&data), "available": true}))
        }

        async fn downloads(
            State(data): State<Arc<SyncMutex<Statistics>>>,
            Json(body): Json<Value>,
        ) -> (StatusCode, Json<Value>) {
            let mut data = data.lock().unwrap();
            let receipts = body["receipts"].as_array().unwrap();
            assert!(receipts.len() <= 20);
            let mut accepted = Vec::new();
            for entry in receipts {
                let receipt = entry["receiptId"].as_str().unwrap().to_owned();
                assert_eq!(Uuid::parse_str(&receipt).unwrap().get_version_num(), 4);
                let id = entry["id"].as_str().unwrap().to_owned();
                assert!(entry["version"].is_string());
                if data.receipts.insert(receipt.clone()) {
                    *data.counts.entry(id).or_default() += 1;
                }
                accepted.push(receipt);
            }
            data.delivery_attempts.push(accepted.clone());
            if std::mem::take(&mut data.lose_first_receipt_ack) {
                return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({})));
            }
            (StatusCode::OK, Json(json!({"accepted": accepted})))
        }

        async fn vote(
            State(data): State<Arc<SyncMutex<Statistics>>>,
            Json(body): Json<Value>,
        ) -> (StatusCode, Json<Value>) {
            let mut data = data.lock().unwrap();
            let key = body["key"].as_str().unwrap().to_owned();
            assert_eq!(Uuid::parse_str(&key).unwrap().get_version_num(), 4);
            assert_eq!(body.as_object().unwrap().len(), 3);
            let id = body["id"].as_str().unwrap().to_owned();
            let score = body["score"].as_u64().unwrap();
            data.submitted_ratings.push(body);
            if std::mem::take(&mut data.reject_rating) {
                return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({})));
            }
            data.ratings.insert((id.clone(), key), score);
            (StatusCode::OK, Json(ratings(&data).remove(&id).unwrap()))
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!(
            "http://{}/api/v1/",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let data = Arc::new(SyncMutex::new(initial));
        let router = Router::new()
            .route("/api/v1/plugin-download-stats", get(totals))
            .route("/api/v1/plugin-downloads", post(downloads))
            .route("/api/v1/plugin-ratings", post(vote))
            .with_state(Arc::clone(&data));
        let task = tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });
        Self { url, data, task }
    }
}

impl Drop for StatisticsHost {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn listing(signing: &SigningKey) -> Host {
    let id = "bilimusic.bili";
    let mut files = Files::new();
    let release = package_release(id, &ranked_package("1.0.0"), &mut files);
    let index = catalog(
        1,
        expires_later(),
        vec![plugin(id, "hot-search", vec![release])],
        vec![],
    );
    Host::start(publication(signing, &index, files)).await
}

#[test]
fn a_verified_install_queues_one_receipt_and_retries_the_same_uuid_across_restart() {
    run(async {
        let signing = SigningKey::new();
        let directory = TemporaryRegistry::new();
        let registry_host = listing(&signing).await;
        let statistics = StatisticsHost::start(Statistics {
            lose_first_receipt_ack: true,
            ..Statistics::default()
        })
        .await;
        let id = "bilimusic.bili";
        let version = Version::new(1, 0, 0);
        let mut registry = directory.client(&signing, vec![registry_host.url.clone()]);
        registry.refresh().await.unwrap();
        registry.install(id, version.clone()).await.unwrap();
        assert!(matches!(
            registry.install(id, version).await,
            Err(PluginError::AlreadyInstalled)
        ));
        let offline_stats = serde_json::to_value(registry.market_stats().await).unwrap();
        assert_eq!(offline_stats["available"], false);
        assert!(statistics.data.lock().unwrap().delivery_attempts.is_empty());

        registry.statistics_origin = Some(statistics.url.clone());
        let first = serde_json::to_value(registry.market_stats().await).unwrap();
        assert_eq!(first["counts"][id], 1);
        let mut reopened = directory.client(&signing, Vec::new());
        reopened.statistics_origin = Some(statistics.url.clone());
        let retried = serde_json::to_value(reopened.market_stats().await).unwrap();
        assert_eq!(retried["counts"][id], 1);
        reopened.market_stats().await;
        let data = statistics.data.lock().unwrap();
        assert_eq!(data.delivery_attempts.len(), 2);
        assert_eq!(data.delivery_attempts[0].len(), 1);
        assert_eq!(data.delivery_attempts[0], data.delivery_attempts[1]);
    });
}

#[test]
fn a_rating_uses_one_per_plugin_key_and_recovers_after_failed_delivery() {
    run(async {
        let signing = SigningKey::new();
        let directory = TemporaryRegistry::new();
        let host = listing(&signing).await;
        let statistics = StatisticsHost::start(Statistics {
            reject_rating: true,
            ..Statistics::default()
        })
        .await;
        let id = "bilimusic.bili";
        let mut registry = directory.client(&signing, vec![host.url.clone()]);
        registry.statistics_origin = Some(statistics.url.clone());
        assert!(matches!(
            registry.rate(id, 0).await,
            Err(PluginError::InvalidRating)
        ));
        assert!(matches!(
            registry.rate(id, 3).await,
            Err(PluginError::NotInstalled)
        ));
        registry.refresh().await.unwrap();
        registry.install(id, Version::new(1, 0, 0)).await.unwrap();

        let state_path = directory.0.join("installed.json");
        let previous: Value = serde_json::from_slice(&fs::read(&state_path).unwrap()).unwrap();
        fs::write(
            &state_path,
            serde_json::to_vec(&previous["installed"]).unwrap(),
        )
        .unwrap();
        assert_eq!(registry.snapshot().await.installed.len(), 1);
        assert!(matches!(
            registry.rate(id, 3).await,
            Err(PluginError::RatingUnavailable)
        ));

        let mut reopened = directory.client(&signing, Vec::new());
        reopened.statistics_origin = Some(statistics.url.clone());
        let initial = serde_json::to_value(reopened.rate(id, 3).await.unwrap()).unwrap();
        assert_eq!(initial, json!({"average": 3.0, "count": 1, "score": 3}));
        let edited = serde_json::to_value(reopened.rate(id, 5).await.unwrap()).unwrap();
        assert_eq!(edited, json!({"average": 5.0, "count": 1, "score": 5}));
        let market = serde_json::to_value(reopened.market_stats().await).unwrap();
        assert_eq!(market["myRatings"][id], 5);
        assert_eq!(market["ratings"][id], json!({"average": 5.0, "count": 1}));
        reopened.uninstall(id).await.unwrap();
        assert!(matches!(
            reopened.rate(id, 2).await,
            Err(PluginError::NotInstalled)
        ));
        let data = statistics.data.lock().unwrap();
        assert_eq!(data.submitted_ratings.len(), 3);
        assert!(
            data.submitted_ratings
                .iter()
                .all(|vote| vote["key"] == data.submitted_ratings[0]["key"])
        );
    });
}
