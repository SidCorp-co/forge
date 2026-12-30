//! What the runner tells core about a box (`box-wire.ts` `boxReportSchema`), on the device's own
//! credential: `POST /api/boxes/:id/report`, and the span clip's and a screenshot's uploads.

use std::future::Future;
use std::pin::Pin;

use runner_transport::CoreClient;
use serde_json::Value;

mod form;
use form::{part, send_form};

pub type Fut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub trait Core: Send + Sync + 'static {
    fn report<'a>(&'a self, box_id: &'a str, body: Value) -> Fut<'a, ()>;
    fn clip<'a>(
        &'a self,
        box_id: &'a str,
        span_id: &'a str,
        clip: Vec<u8>,
        still: Vec<u8>,
    ) -> Fut<'a, Result<(), String>>;
    fn shot<'a>(
        &'a self,
        box_id: &'a str,
        act_id: &'a str,
        png: Vec<u8>,
    ) -> Fut<'a, Result<(), String>>;
}

impl Core for CoreClient {
    fn report<'a>(&'a self, box_id: &'a str, body: Value) -> Fut<'a, ()> {
        Box::pin(async move {
            let path = format!("/api/boxes/{box_id}/report");
            match self.post(&path).json(&body).send().await {
                Ok(r) if r.status().is_success() => {}
                Ok(r) => {
                    let status = r.status();
                    let text = r.text().await.unwrap_or_default();
                    tracing::warn!(
                        "[box] {box_id}: core answered the {} report {status}: {text}",
                        body["kind"]
                    );
                }
                Err(e) => tracing::warn!(
                    "[box] {box_id}: the {} report did not reach core: {e}",
                    body["kind"]
                ),
            }
        })
    }

    fn clip<'a>(
        &'a self,
        box_id: &'a str,
        span_id: &'a str,
        clip: Vec<u8>,
        still: Vec<u8>,
    ) -> Fut<'a, Result<(), String>> {
        Box::pin(async move {
            let parts = [
                part("clip", "clip.mp4", "video/mp4", clip),
                part("still", "still.png", "image/png", still),
            ];
            let path = format!("/api/boxes/{box_id}/spans/{span_id}/clip");
            send_form(self, &path, &parts, "clip").await
        })
    }

    fn shot<'a>(
        &'a self,
        box_id: &'a str,
        act_id: &'a str,
        png: Vec<u8>,
    ) -> Fut<'a, Result<(), String>> {
        Box::pin(async move {
            let parts = [part("shot", "shot.png", "image/png", png)];
            let path = format!("/api/boxes/{box_id}/acts/{act_id}/shot");
            send_form(self, &path, &parts, "screenshot").await
        })
    }
}
