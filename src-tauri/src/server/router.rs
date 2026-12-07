use axum::{routing::get, Router};
use tower_http::{
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};

use super::state::AppState;

/// Montaje de rutas: health check + assets estáticos del frontend.
/// `fallback_service` con SPA fallback para que /mesero, /caja, /setup, etc.
/// resuelvan a index.html (requerido por React Router).
/// Los handlers REST y el upgrade a WebSocket se agregarán sobre este router.
pub fn build(state: AppState) -> Router {
    let index = format!("{}/index.html", state.static_dir);
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .fallback_service(ServeDir::new(&state.static_dir).fallback(ServeFile::new(index)))
        .layer(TraceLayer::new_for_http())
}
