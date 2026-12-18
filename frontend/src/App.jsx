import { DEMO, useRoute } from "./lib/router";
import RequestPage from "./pages/RequestPage";
import TrackPage from "./pages/TrackPage";
import TechPage from "./pages/TechPage";
import TechAppPage from "./pages/TechAppPage";
import Dispatch from "./pages/dispatch/Dispatch";
import DemoBar from "./components/DemoBar";

export default function App() {
  const route = useRoute();
  let page;
  if (route.name === "dispatch") page = <Dispatch />;
  else if (route.name === "tech") page = <TechPage key={route.token} token={route.token} />;
  else if (route.name === "techapp") page = <TechAppPage />;
  else if (route.name === "track") page = <TrackPage key={route.token} token={route.token} />;
  else page = <RequestPage />;
  return (
    <>
      {page}
      {DEMO && <DemoBar />}
    </>
  );
}
