import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { PairPage } from "./PairPage.js";
import { installPress } from "./press.js";
import { RemoteApp } from "./RemoteApp.js";
import "./remote.css";

installPress();

// The companion serves this entry for every path. /pair is where the wall's QR lands.
const root = window.location.pathname === "/pair" ? <PairPage /> : <RemoteApp />;

createRoot(document.getElementById("root")!).render(<StrictMode>{root}</StrictMode>);
