mod backup;
mod db;
mod domain;
mod modules;
mod security;
mod server;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt::init();

    tauri::Builder::default()
        .setup(|_app| {
            tauri::async_runtime::spawn(async move {
                let config = server::ServerConfig {
                    host: std::env::var("BARRA_HOST").unwrap_or_else(|_| "0.0.0.0".into()),
                    port: std::env::var("BARRA_PORT")
                        .ok()
                        .and_then(|p| p.parse().ok())
                        .unwrap_or(8080),
                    db_path: std::env::var("BARRA_DB_PATH")
                        .unwrap_or_else(|_| "./data/barralan.sqlite".into()),
                    static_dir: "./web/dist".into(),
                };
                if let Err(e) = server::start(config).await {
                    eprintln!("[BarraLAN] error del servidor: {e}");
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
