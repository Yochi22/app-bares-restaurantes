//! RBAC y tokens efímeros SES-XXXX firmados con HMAC-SHA256.
//! En producción la clave se ancla al keyring del SO (no se guarda en archivo).

/// Roles del sistema (separación estricta de permisos).
pub enum Role {
    Admin,
    Manager,
    Cashier,
    Waiter,
    Client,
}
