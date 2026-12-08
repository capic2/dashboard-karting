from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from typing import Any


METRIC_XML_NAMES = {
    "speed": ("speed", "kph"),
    "rpm": ("cadence", None),
    "gear": ("calculated_gear", None),
    "lap": ("lap", None),
    "lap_time": ("laptime", None),
    "engine_temp": ("temp", None),
    "exhaust_temp": ("exhaust_temp", None),
    "heart_rate": ("hr", None),
}
_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
METRIC_LABELS = {
    "speed": "VITESSE",
    "rpm": "RÉGIME MOTEUR",
    "gear": "RAPPORT",
    "lap": "TOUR",
    "lap_time": "TEMPS AU TOUR",
    "engine_temp": "TEMP. MOTEUR",
    "exhaust_temp": "TEMP. ÉCHAPPEMENT",
    "heart_rate": "FRÉQUENCE CARDIAQUE",
}


def validate_overlay_layout(layout: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not isinstance(layout, list) or len(layout) > 16:
        raise ValueError("Le layout accepte au maximum 16 widgets")
    if not layout:
        raise ValueError("Le layout doit contenir au moins un widget")
    normalized = []
    seen: set[str] = set()
    for item in layout:
        if not isinstance(item, dict):
            raise ValueError("Widget de layout invalide")
        widget_id = str(item.get("id", ""))
        metric = str(item.get("metric", ""))
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,48}", widget_id) or widget_id in seen:
            raise ValueError("Identifiant de widget invalide")
        if metric not in METRIC_XML_NAMES:
            raise ValueError("Mesure de télémétrie invalide")
        seen.add(widget_id)
        x = _bounded_number(item.get("x"), 0, 1920, "position horizontale")
        y = _bounded_number(item.get("y"), 0, 1080, "position verticale")
        size = _bounded_number(item.get("size"), 8, 128, "taille")
        color = str(item.get("color", "#ffffff"))
        if not _COLOR.fullmatch(color):
            raise ValueError("Couleur de widget invalide")
        normalized.append({"id": widget_id, "metric": metric, "x": x, "y": y, "size": size, "color": color.upper(), "visible": item.get("visible", True) is not False})
    if normalized and not any(item["visible"] for item in normalized):
        raise ValueError("Le layout doit garder au moins un widget visible")
    return normalized


def _bounded_number(value: Any, minimum: float, maximum: float, label: str) -> int:
    if isinstance(value, bool):
        raise ValueError(f"{label.capitalize()} invalide")
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label.capitalize()} invalide") from exc
    if not minimum <= number <= maximum:
        raise ValueError(f"{label.capitalize()} hors limites")
    return round(number)


def overlay_layout_xml(layout: list[dict[str, Any]]) -> bytes:
    root = ET.Element("layout")
    for item in validate_overlay_layout(layout):
        if not item["visible"]:
            continue
        metric, units = METRIC_XML_NAMES[item["metric"]]
        if item["metric"] == "lap_time":
            metric = "laptime_str"
        rgb = ",".join(str(int(item["color"][index : index + 2], 16)) for index in (1, 3, 5))
        widget_width = max(180, min(520, round(item["size"] * 3.2)))
        frame = ET.SubElement(root, "frame", {
            "x": str(min(item["x"], 1920 - widget_width)),
            "y": str(min(item["y"], 1080 - item["size"] - 34)),
            "width": str(widget_width),
            "height": str(item["size"] + 34),
            "cr": "12",
            "bg": "7,9,8,205",
            "outline": "200,240,100,170",
            "name": f"frame_{item['id']}",
        })
        ET.SubElement(frame, "component", {
            "type": "text",
            "x": "10",
            "y": "5",
            "size": "12",
            "rgb": "212,223,202",
            "name": f"label_{item['id']}",
        }).text = METRIC_LABELS[item["metric"]]
        attributes = {
            "type": "metric",
            "metric": metric,
            "dp": "1" if item["metric"] == "lap_time" else "0",
            "size": str(item["size"]),
            "x": "10",
            "y": "22",
            "align": "left",
            "name": f"karting_{item['id']}",
            "rgb": rgb,
        }
        if units:
            attributes["units"] = units
        ET.SubElement(frame, "component", attributes)
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)
