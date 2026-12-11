"""Serve timestamped Frigate recording stills through Home Assistant."""

from aiohttp import web
from custom_components.frigate.views import FrigateProxyView, ProxiedURL
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession

DOMAIN = "blue_frigate_preview"
CONFIG_SCHEMA = cv.empty_config_schema(DOMAIN)


class RecordingFrameView(FrigateProxyView):
    """Use the configured Frigate instance and its existing authentication."""

    url = (
        "/api/blue_frigate_preview/{frigate_instance_id:[^/]+}"
        "/frame/{camera:[a-zA-Z0-9_-]+}/{timestamp:[0-9]{1,12}}.jpg"
    )
    name = "api:blue_frigate_preview:recording_frame"
    requires_auth = True

    def _get_proxied_url_impl(self, request: web.Request, **kwargs) -> ProxiedURL:
        camera = kwargs["camera"]
        timestamp = kwargs["timestamp"]
        return ProxiedURL(
            url=self._get_fqdn_path(
                request,
                f"api/{camera}/recordings/{timestamp}/snapshot.jpg",
                frigate_instance_id=kwargs["frigate_instance_id"],
            ),
            headers=kwargs["headers"],
            query_params={"height": "360"},
        )


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    """Register the authenticated recording frame endpoint."""
    hass.http.register_view(RecordingFrameView(async_get_clientsession(hass)))
    return True
