import { useLocation, useNavigate } from "react-router-dom";

/**
 * Back means the previous screen: wherever you came from — a pack, the
 * Agents list, a search. Only a page opened fresh (the first screen after
 * launch, so there's nothing in-app to return to) falls back to `fallback`,
 * its parent; leaving the app instead would be worse.
 */
export function useBack(fallback: string) {
  const navigate = useNavigate();
  const location = useLocation();
  const entry = typeof window === "undefined" ? undefined : window.history.state;
  // A replace at index zero can assign a new key without adding an in-app entry.
  const hasHistory =
    entry?.key === location.key && typeof entry.idx === "number" ? entry.idx > 0 : location.key !== "default";
  const back = () => (hasHistory ? navigate(-1) : navigate(fallback, { replace: true }));
  return { back, hasHistory };
}
