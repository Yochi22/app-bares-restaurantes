use super::{BillingService, ReceiptData, ReceiptResult};
use crate::domain::error::{AppError, Result};

/// Nota de Consumo Interna (core, sin dependencias externas).
pub struct InternalReceiptDriver;

impl BillingService for InternalReceiptDriver {
    fn driver_name(&self) -> &'static str {
        "internal_receipt"
    }

    fn emit(&self, data: &ReceiptData) -> Result<ReceiptResult> {
        if data.items.is_empty() {
            return Err(AppError::Business("no hay ítems para emitir".into()));
        }
        // El correlativo atómico y el payload JSON final se resuelven en la capa
        // de persistencia (BEGIN IMMEDIATE sobre `sequences`).
        Ok(ReceiptResult {
            driver: self.driver_name().to_string(),
            correlative: 0,
            payload: format!("nota_consumo:{}", data.order_id),
        })
    }
}
