import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import * as serviceWorkerRegistration from "./serviceWorkerRegistration";

const container = document.getElementById("root");

if (container === null) {
  throw new Error("The application root element was not found.");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
);

serviceWorkerRegistration.register();
