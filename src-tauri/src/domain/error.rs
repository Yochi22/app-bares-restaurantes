use thiserror::Error;

/// Error unificado de la aplicación.
#[derive(Debug, Error)]
pub enum AppError {
    #[error("base de datos: {0}")]
    Db(#[from] rusqlite::Error),

    #[error("io: {0}")]
    Io(#[from] std::io::Error),

    #[error("no autorizado")]
    Unauthorized,

    #[error("sesión expirada")]
    SessionExpired,

    #[error("precio inválido: {0}")]
    InvalidPrice(String),

    #[error("{0}")]
    Business(String),
}

pub type Result<T> = std::result::Result<T, AppError>;
