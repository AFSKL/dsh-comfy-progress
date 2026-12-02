"""dsh_progress_bridge — read-only progress endpoint for the Harness UI.

ComfyUI's progress events are *targeted*: `server.py`'s `send_json(event, data,
sid)` only delivers to the submitting socket, and `execution.py` sets
`server.client_id` from `extra_data["client_id"]` of the prompt being run. A
second WebSocket therefore sees nothing unless it submitted the prompt itself.
This node exposes the same data over HTTP instead, so any local UI can poll it
no matter which process submitted the job.

What it adds to ComfyUI:

    GET /dsh/progress
    {
      "prompt_id": "...",
      "nodes": {
        "8": {"state": "running", "value": 24, "max": 50, "class_type": "KSampler", ...}
      }
    }

It registers no nodes, ships no web assets, and only reads
`comfy_execution.progress.get_progress_state()`. Removing this directory removes
the endpoint completely; ComfyUI keeps working either way — every import is
guarded and failures degrade to a 503 rather than raising at startup.
"""

import logging

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

_ROUTE_PATH = "/dsh/progress"

try:
    from aiohttp import web
    from server import PromptServer

    _IMPORT_ERROR = None
except Exception as exc:  # pragma: no cover - only on an incompatible build
    web = None
    PromptServer = None
    _IMPORT_ERROR = exc


def _class_type_of(registry, node_id):
    """The prompt's `class_type` for a node, or None when the graph moved on."""
    try:
        node = registry.dynprompt.get_node(node_id)
    except Exception:
        return None
    if isinstance(node, dict):
        value = node.get("class_type")
        return value if isinstance(value, str) else None
    return None


def _serialize_nodes(registry):
    nodes = {}
    raw = getattr(registry, "nodes", None)
    if not isinstance(raw, dict):
        return nodes
    for node_id, state in raw.items():
        if not isinstance(state, dict):
            continue
        node_state = state.get("state")
        # NodeState is an Enum; JSON needs its value. Anything unexpected is
        # reported verbatim so a future ComfyUI rename is visible, not fatal.
        if hasattr(node_state, "value"):
            node_state = node_state.value
        entry = {
            "state": str(node_state) if node_state is not None else "pending",
            "value": state.get("value", 0),
            "max": state.get("max", 1),
            "class_type": _class_type_of(registry, node_id),
        }
        try:
            entry["display_node_id"] = registry.dynprompt.get_display_node_id(node_id)
            entry["real_node_id"] = registry.dynprompt.get_real_node_id(node_id)
        except Exception:
            pass
        nodes[str(node_id)] = entry
    return nodes


def _register():
    if _IMPORT_ERROR is not None:
        logging.warning(
            "[dsh_progress_bridge] disabled: %s", _IMPORT_ERROR
        )
        return

    try:
        from comfy_execution.progress import get_progress_state
    except Exception as exc:
        logging.warning(
            "[dsh_progress_bridge] disabled: comfy_execution.progress unavailable (%s)", exc
        )
        return

    routes = PromptServer.instance.routes

    @routes.get(_ROUTE_PATH)
    async def dsh_progress(request):
        try:
            registry = get_progress_state()
            payload = {
                "prompt_id": getattr(registry, "prompt_id", None) or None,
                "nodes": _serialize_nodes(registry),
            }
            return web.json_response(payload, headers={"cache-control": "no-store"})
        except Exception as exc:  # never break a generation because of a probe
            logging.warning("[dsh_progress_bridge] snapshot failed: %s", exc)
            return web.json_response(
                {"error": "progress unavailable", "detail": str(exc)},
                status=503,
                headers={"cache-control": "no-store"},
            )

    logging.info("[dsh_progress_bridge] serving %s", _ROUTE_PATH)


try:
    _register()
except Exception as exc:  # pragma: no cover - startup must survive anything
    logging.warning("[dsh_progress_bridge] not registered: %s", exc)
