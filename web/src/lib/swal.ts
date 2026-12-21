import Swal from "sweetalert2";
import "sweetalert2/dist/sweetalert2.min.css";

// SweetAlert2 con tema BarraLAN (esmeralda, esquinas redondeadas).
export const swal = Swal.mixin({
  confirmButtonColor: "#161a22",
  cancelButtonColor: "#e5e7eb",
  background: "#ffffff",
  color: "#161a22",
  iconColor: "#10b981",
  customClass: {
    popup: "font-sans rounded-xl",
    title: "font-bold tracking-tight",
    cancelButton: "!text-slate-700",
  },
});

/** Avisos de salón: franja de tinta, sin iconos de sistema operativo. */
const toastBase = {
  toast: true,
  position: "top-end" as const,
  showConfirmButton: false,
  background: "#161a22",
  color: "#ffffff",
  iconColor: "#10b981",
  customClass: { popup: "font-sans rounded-lg !shadow-xl", title: "!text-sm !font-semibold" },
};

// `titleText` y no `title`: SweetAlert2 interpreta `title` como HTML, y aquí entran
// nombres escritos por clientes y personal.
export function toastSuccess(title: string) {
  // Toast y no modal: un modal encima de un diálogo que se cierra bloqueaba los
  // toques casi 2 s y dejaba la app con aria-hidden (invisible a lectores de pantalla).
  return Swal.fire({ ...toastBase, icon: "success", titleText: title, timer: 1800 });
}

/** Confirmación breve que no tapa la pantalla (servir un ítem, por ejemplo). */
export function toastDone(title: string) {
  return Swal.fire({ ...toastBase, icon: "success", titleText: title, timer: 1500 });
}

/** Aviso no bloqueante para eventos del salón (mesa que llama, pedido nuevo…). */
export function toastAlert(title: string) {
  return Swal.fire({ ...toastBase, iconColor: "#f5b544", icon: "warning", titleText: title, timer: 4000, timerProgressBar: true });
}

export function confirmDialog(
  title: string,
  text: string,
  confirmText = "Confirmar",
  cancelText = "Cancelar",
) {
  return swal.fire({
    titleText: title,
    text,
    icon: "question",
    showCancelButton: true,
    confirmButtonText: confirmText,
    cancelButtonText: cancelText,
    reverseButtons: true,
  });
}
