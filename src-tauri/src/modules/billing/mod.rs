//! Motor tributario: patrón Strategy.
//! Por defecto emite Nota de Consumo Interna; el add-on fiscal SENIAT es opcional.

use crate::domain::error::Result;

pub struct ReceiptData {
    pub order_id: String,
    pub total_minor: i64,
    pub currency: String,
    pub items: Vec<ReceiptItem>,
}

pub struct ReceiptItem {
    pub name: String,
    pub qty: i64,
    pub unit_price_minor: i64,
}

pub struct ReceiptResult {
    pub driver: String,
    pub correlative: i64,
    pub payload: String,
}

/// Contrato del motor de facturación (Strategy).
pub trait BillingService: Send + Sync {
    fn driver_name(&self) -> &'static str;
    fn emit(&self, data: &ReceiptData) -> Result<ReceiptResult>;
}

mod internal_receipt;

pub use internal_receipt::InternalReceiptDriver;

#[cfg(feature = "seniat")]
pub mod seniat;
