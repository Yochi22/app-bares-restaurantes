import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { startSync } from "./lib/sync";
import "./styles/globals.css";

import "@fontsource/plus-jakarta-sans/400.css";
import "@fontsource/plus-jakarta-sans/500.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/plus-jakarta-sans/700.css";
import "@fontsource/plus-jakarta-sans/800.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";

// Si el servidor local responde, todos los dispositivos comparten la misma
// cuenta en tiempo real; si no, la app sigue funcionando 100% local.
void startSync();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
