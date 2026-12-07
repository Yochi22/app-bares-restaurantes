use crate::db::Db;

/// Estado compartido del servidor (pool + directorio de assets estáticos).
#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub static_dir: String,
}

impl AppState {
    pub fn new(db: Db, static_dir: String) -> Self {
        Self { db, static_dir }
    }
}
