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
  // React Router gives the very first entry of a session the key "default".
  const hasHistory = location.key !== "default";
  const back = () => (hasHistory ? navigate(-1) : navigate(fallback, { replace: true }));
  return { back, hasHistory };
}
