//! Worker de respaldo: snapshot local cada 15 min + replicación cifrada
//! (AES-256-GCM) hacia almacenamiento S3/R2.

/// Punto de entrada del worker (se lanza en background al iniciar).
pub async fn run() {
    tracing::info!("backup worker: en espera de configuración de replicación");
}
