use std::sync::Arc;
use tokio_rusqlite::Connection;

use crate::domain::error::{AppError, Result};

/// Conexión SQLite en modo WAL: 1 escritor + N lectores concurrentes.
/// Para correlativos atómicos usar `BEGIN IMMEDIATE` sobre `writer()`.
#[derive(Clone)]
pub struct Db {
    writer: Arc<Connection>,
}

impl Db {
    pub async fn open(path: &str) -> Result<Self> {
        if let Some(parent) = std::path::Path::new(path).parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }

        let conn = Connection::open(path)
            .await
            .map_err(|e| AppError::Business(format!("abrir BD: {e}")))?;

        conn.call(|c| {
            c.pragma_update(None, "journal_mode", "WAL")?;
            c.pragma_update(None, "synchronous", "NORMAL")?;
            c.pragma_update(None, "foreign_keys", "ON")?;
            c.pragma_update(None, "busy_timeout", 5000)?;
            Ok(())
        })
        .await
        .map_err(|e| AppError::Business(format!("configurar BD: {e}")))?;

        Ok(Self {
            writer: Arc::new(conn),
        })
    }

    pub fn writer(&self) -> Arc<Connection> {
        self.writer.clone()
    }
}
