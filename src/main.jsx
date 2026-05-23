import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Overlay from "./Overlay";
import Settings from "./Settings";
import "./index.css";

const label = getCurrentWindow().label;

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    {label === "overlay" ? <Overlay /> : <Settings />}
  </React.StrictMode>
);
