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
_WIDGET_VARIANTS = {"value", "gauge", "speedometer", "arc", "radial", "digital", "compass", "bar", "chart", "asi"}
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
METRIC_UNITS = {
    "speed": "km/h",
    "rpm": "tr/min",
    "engine_temp": "°C",
    "exhaust_temp": "°C",
    "heart_rate": "bpm",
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
        width = _bounded_number(item.get("width", max(180, size * 4)), 48, 900, "largeur")
        height = _bounded_number(item.get("height", size + 42), 24, 360, "hauteur")
        color = str(item.get("color", "#ffffff"))
        if not _COLOR.fullmatch(color):
            raise ValueError("Couleur de widget invalide")
        group_name = str(item.get("group_name", "")).strip()
        if len(group_name) > 64:
            raise ValueError("Nom de groupe trop long")
        name = str(item.get("name", "")).strip()
        if len(name) > 100:
            raise ValueError("Nom de widget trop long")
        text_align = item.get("text_align", "left")
        if text_align not in {"left", "center", "right"}:
            raise ValueError("Alignement du texte invalide")
        normalized.append({
            "id": widget_id,
            "metric": metric,
            "x": x,
            "y": y,
            "size": size,
            "width": width,
            "height": height,
            "color": color.upper(),
            "visible": item.get("visible", True) is not False,
            "show_label": item.get("show_label", True) is not False,
            "show_unit": item.get("show_unit", True) is not False,
            "background": item.get("background", True) is not False,
            "variant": item.get("variant") if item.get("variant") in _WIDGET_VARIANTS else "value",
            "text_align": text_align,
            "name": name or None,
            "group_name": group_name or None,
        })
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
        widget_width = item["width"]
        parent = root
        x = min(item["x"], 1920 - widget_width)
        y = min(item["y"], 1080 - item["height"])
        if item["background"]:
            parent = ET.SubElement(root, "frame", {
                "x": str(x),
                "y": str(y),
                "width": str(widget_width),
                "height": str(item["height"]),
                "cr": "12",
                "bg": "7,9,8,205",
                "outline": "200,240,100,170",
                "name": f"frame_{item['id']}",
            })
            x = 10
            y = 5
        if item["variant"] in {"gauge", "speedometer", "asi"} and item["metric"] == "speed":
            gauge_size = min(item["width"], item["height"])
            ET.SubElement(parent, "component", {
                "type": "msi",
                "metric": "speed",
                "textsize": str(max(10, round(item["size"] * 0.3))),
                "needle": "1",
                "units": "kph",
                "size": str(gauge_size),
                "end": "240",
                "yellow": "200",
                "green": "150",
                "x": str(x),
                "y": str(y),
                "name": f"gauge_{item['id']}",
            })
            continue
        if item["variant"] in {"gauge", "bar"} and item["metric"] == "rpm":
            ET.SubElement(parent, "component", {
                "type": "rpm_bar",
                "x": str(x),
                "y": str(y),
                "width": str(item["width"]),
                "height": str(min(item["height"], 80)),
                "segments": "17",
                "segment_width": "8",
                "segment_spacing": "2",
                "max_rpm": "16000",
                "size": str(max(10, round(item["size"] * 0.35))),
                "show_label": "true" if item["show_label"] else "false",
                "name": f"gauge_{item['id']}",
            })
            continue
        if item["show_label"]:
            ET.SubElement(parent, "component", {
                "type": "text",
                "x": str(x),
                "y": str(y),
                "size": str(max(10, round(item["size"] * 0.28))),
                "rgb": "212,223,202",
                "align": item["text_align"],
                "name": f"label_{item['id']}",
            }).text = item.get("name") or METRIC_LABELS[item["metric"]]
        attributes = {
            "type": "metric",
            "metric": metric,
            "dp": "1" if item["metric"] == "lap_time" else "0",
            "size": str(item["size"]),
            "x": str(x),
            "y": str(y + max(8, round(item["size"] * (0.55 if item["show_label"] else 0.1)))),
            "align": item["text_align"],
            "name": f"karting_{item['id']}",
            "rgb": rgb,
        }
        if units and item["show_unit"]:
            attributes["units"] = units
        ET.SubElement(parent, "component", attributes)
        unit = METRIC_UNITS.get(item["metric"])
        if unit and item["show_unit"]:
            ET.SubElement(parent, "component", {
                "type": "text",
                "x": str(x + max(58, round(item["size"] * 2.8))),
                "y": str(y + max(8, round(item["size"] * (0.55 if item["show_label"] else 0.1)))),
                "size": str(max(10, round(item["size"] * 0.38))),
                "rgb": rgb,
                "align": item["text_align"],
                "name": f"unit_{item['id']}",
            }).text = unit
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)
