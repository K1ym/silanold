/** The retired guest page's path. Render scenarios still load it to keep the connection runtime idle. */
const GUEST_PAGE_PATH = "/guest";

export function isGuestPage(): boolean {
  return window.location.pathname === GUEST_PAGE_PATH;
}
