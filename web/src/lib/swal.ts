import Swal from "sweetalert2";
import "sweetalert2/dist/sweetalert2.min.css";

// SweetAlert2 con tema BarraLAN (esmeralda, esquinas redondeadas).
export const swal = Swal.mixin({
  confirmButtonColor: "#10b981",
  cancelButtonColor: "#64748b",
  background: "#ffffff",
  color: "#1f2937",
  customClass: {
    popup: "font-sans rounded-2xl",
    title: "text-slate-800 font-semibold",
  },
});

export function toastSuccess(title: string) {
  return swal.fire({ icon: "success", title, timer: 1800, showConfirmButton: false });
}

/** Confirmación breve que no tapa la pantalla (servir un ítem, por ejemplo). */
export function toastDone(title: string) {
  return swal.fire({
    toast: true,
    position: "top-end",
    icon: "success",
    title,
    timer: 1500,
    showConfirmButton: false,
  });
}

/** Aviso no bloqueante para eventos del salón (mesa que llama, pedido nuevo…). */
export function toastAlert(title: string) {
  return swal.fire({
    toast: true,
    position: "top-end",
    icon: "info",
    title,
    timer: 4000,
    timerProgressBar: true,
    showConfirmButton: false,
  });
}

export function confirmDialog(
  title: string,
  text: string,
  confirmText = "Confirmar",
  cancelText = "Cancelar",
) {
  return swal.fire({
    title,
    text,
    icon: "question",
    showCancelButton: true,
    confirmButtonText: confirmText,
    cancelButtonText: cancelText,
    reverseButtons: true,
  });
}
