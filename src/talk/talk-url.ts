import type { Hass, TalkConfig } from "../types";
import { cancellable } from "../state/async-request";

export async function talkWebSocketUrl(config: TalkConfig, hass?: Hass, instance = "frigate", origin = window.location.origin): Promise<string> {
  if (!config.stream_name?.trim()) throw new Error("Talk requires a dedicated stream_name");
  let url: URL;
  if (config.go2rtc_url) {
    // Compatibility with the existing standalone talk-button-card configuration.
    url = new URL(config.go2rtc_url, origin);
    if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol) || url.username || url.password)
      throw new Error("Use a go2rtc proxy URL without embedded credentials");
    url.pathname = url.pathname.replace(/\/$/, "") + "/api/ws";
    url.searchParams.set("src", config.stream_name);
    url.searchParams.set("media", "microphone");
  } else {
    if (!hass) throw new Error("Home Assistant is required for the authenticated talk connection");
    const path = "/api/frigate/" + encodeURIComponent(instance) + "/go2rtc/ws/api/ws?src=" +
      encodeURIComponent(config.stream_name) + "&media=microphone";
    const result = await cancellable(hass.callWS<{path?: string}>({ type: "auth/sign_path", path, expires: 180 }));
    if (!result?.path) throw new Error("Home Assistant did not authorize talk");
    url = new URL(result.path, origin);
    if (url.origin !== new URL(origin).origin) throw new Error("Unexpected talk authorization origin");
  }
  url.protocol = ["https:", "wss:"].includes(url.protocol) ? "wss:" : "ws:";
  if (new URL(origin).protocol === "https:" && url.protocol !== "wss:")
    throw new Error("HTTPS requires a secure talk proxy");
  return url.toString();
}
