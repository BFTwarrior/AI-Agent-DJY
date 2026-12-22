// Configure blocked domains before installation. Subdomains are also blocked.
export const blockedDomains = [];
export function allowed(url) {
  try {
    if (typeof url !== "string" || url.length > 4096) return false;
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/\.+$/, "");
    return ["https:", "http:"].includes(u.protocol) && !!host && host !== "launcher" &&
      !u.username && !u.password && !blockedDomains.some(domain => {
        const d = domain.trim().toLowerCase().replace(/\.+$/, "");
        return host === d || host.endsWith("." + d);
      });
  } catch { return false; }
}
