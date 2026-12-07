pub mod api;
pub mod router;
pub mod state;
pub mod ws;

use std::net::SocketAddr;

#[derive(Clone)]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    pub db_path: String,
    pub static_dir: String,
}

pub async fn start(config: ServerConfig) -> crate::domain::error::Result<()> {
    let db = crate::db::Db::open(&config.db_path).await?;
    let state = state::AppState::new(db, config.static_dir);
    let app = router::build(state);

    let addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .map_err(|e| crate::domain::error::AppError::Business(e.to_string()))?;

    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!("BarraLAN POS escuchando en http://{addr}");
    axum::serve(listener, app).await?;
    Ok(())
}
