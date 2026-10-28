import { DEMO } from "../lib/router";
import { httpApi } from "./http";
import { demoApi } from "./demo";

// The demo build swaps in an in-browser backend with the same rules, so every screen can be
// tested without a server. Production always uses the FastAPI backend.
export const api = DEMO ? demoApi : httpApi;
export { ApiError } from "./error";
