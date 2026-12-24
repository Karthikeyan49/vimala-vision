import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { applySkin } from "./lib/uiSkin";

// The office look, set before the first paint.
applySkin(window.location.pathname);

ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
