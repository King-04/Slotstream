import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CssBaseline, ThemeProvider } from "@mui/material";
import { ConfigProvider } from "antd";
import "@fontsource-variable/manrope";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "sweetalert2/dist/sweetalert2.min.css";
import "./styles/global.css";
import { antdTheme, muiTheme } from "./theme";
import { WalletProvider } from "./wallet/WalletContext";
import { App } from "./App";

// Clickjacking guard for hosts that can't send frame-ancestors headers.
if (window.top !== window.self && import.meta.env.VITE_EMBED !== "1") {
  document.body.innerHTML = "";
  throw new Error("Slotstream can't be embedded in another site.");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider theme={muiTheme}>
        <CssBaseline />
        <ConfigProvider theme={antdTheme}>
          <WalletProvider>
            <App />
          </WalletProvider>
        </ConfigProvider>
    </ThemeProvider>
  </StrictMode>,
);
