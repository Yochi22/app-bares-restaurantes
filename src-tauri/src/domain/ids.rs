use uuid::Uuid;

/// Genera un UUIDv7 (ordenable temporalmente) como String.
pub fn new_id() -> String {
    Uuid::now_v7().to_string()
}
