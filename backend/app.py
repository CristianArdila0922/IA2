import math
import time
import uuid
from typing import List, Optional, Dict
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

app = FastAPI(
    title="inDrive - Sistema Avanzado de Movilidad API",
    description="Backend funcional para Seguridad en Tiempo Real, Centro de Notificaciones y Geolocalización con Dead Reckoning.",
    version="1.0.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- BASE DE DATOS EN MEMORIA (Simulación funcional lista para correr) ---
drivers_db: Dict[str, dict] = {
    
    "DRV-001": {
        "id": "DRV-001",
        "name": "Carlos Mendoza",
        "vehicle": "Kia Picanto - HEN-610",
        "verified": True,
        "last_biometric_check": time.time(),
        "panic_active": False,
        "route_deviation": False,
        "lat": 4.6097,
        "lng": -74.0817,
        "speed_mps": 11.0,  # ~40 km/h
        "heading_deg": 45.0,
        "offline_buffer_synced": 0 ;
    }
}

EXPECTED_ROUTE_CENTER = {"lat": 4.6097, "lng": -74.0817}
MAX_ALLOWED_DEVIATION_METERS = 500.0

notifications_db: List[dict] = [
    {
        "id": str(uuid.uuid4())[:8],
        "category": "critical",
        "title": "Viaje Activo Iniciado",
        "message": "El conductor Carlos Mendoza ha iniciado el recorrido.",
        "count": 1,
        "timestamp": time.strftime("%H:%M:%S"),
        "read": False
    },
    {
        "id": str(uuid.uuid4())[:8],
        "category": "promo",
        "title": "20% de descuento en tu próximo viaje",
        "message": "Usa el código PARCERO20 hoy mismo.",
        "count": 1,
        "timestamp": time.strftime("%H:%M:%S"),
        "read": False
    }
]

notification_preferences = {
    "critical": True,
    "operational": True,
    "promo": False
}

# --- MODELOS PYDANTIC ---
class BiometricCheckRequest(BaseModel):
    driver_id: str
    face_match_score: float

class PanicAlertRequest(BaseModel):
    driver_id: str
    lat: float
    lng: float
    reason: Optional[str] = "Botón de pánico activado por el usuario"

class GPSCoordinate(BaseModel):
    lat: float
    lng: float
    speed_mps: float
    heading_deg: float
    timestamp: float

class GPSSyncBatchRequest(BaseModel):
    driver_id: str
    coordinates: List[GPSCoordinate]

class NotificationCreate(BaseModel):
    category: str
    title: str
    message: str

class NotificationPrefsUpdate(BaseModel):
    critical: bool
    operational: bool
    promo: bool

# --- UTILIDADES MATEMÁTICAS (Haversine & Dead Reckoning) ---
def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    R = 6371000.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    return 2 * R * math.atan2(math.sqrt(a), math.sqrt(1 - a))

def predict_dead_reckoning(lat: float, lng: float, speed_mps: float, heading_deg: float, dt_seconds: float) -> dict:
    R = 6371000.0
    distance = speed_mps * dt_seconds
    bearing = math.radians(heading_deg)
    lat1 = math.radians(lat)
    lon1 = math.radians(lng)

    lat2 = math.asin(math.sin(lat1) * math.cos(distance / R) +
                     math.cos(lat1) * math.sin(distance / R) * math.cos(bearing))
    lon2 = lon1 + math.atan2(math.sin(bearing) * math.sin(distance / R) * math.cos(lat1),
                             math.cos(distance / R) - math.sin(lat1) * math.sin(lat2))
    return {
        "predicted_lat": round(math.degrees(lat2), 6),
        "predicted_lng": round(math.degrees(lon2), 6),
        "dt_seconds": dt_seconds
    }

def add_smart_notification(category: str, title: str, message: str):
    for notif in notifications_db:
        if notif["title"] == title and notif["category"] == category and not notif["read"]:
            notif["count"] += 1
            notif["message"] = message
            notif["timestamp"] = time.strftime("%H:%M:%S")
            return notif
    new_notif = {
        "id": str(uuid.uuid4())[:8],
        "category": category,
        "title": title,
        "message": message,
        "count": 1,
        "timestamp": time.strftime("%H:%M:%S"),
        "read": False
    }
    notifications_db.insert(0, new_notif)
    return new_notif

# --- ENDPOINTS REQUERIMIENTO 1: SEGURIDAD EN TIEMPO REAL ---
@app.get("/api/driver/{driver_id}")
def get_driver_status(driver_id: str):
    if driver_id not in drivers_db:
        raise HTTPException(status_code=404, detail="Conductor no encontrado")
    return drivers_db[driver_id]

@app.post("/api/security/biometric")
def verify_biometric(req: BiometricCheckRequest):
    driver = drivers_db.get(req.driver_id)
    if not driver:
        raise HTTPException(status_code=404, detail="Conductor no encontrado")
    is_valid = req.face_match_score >= 0.85
    driver["verified"] = is_valid
    driver["last_biometric_check"] = time.time()
    if not is_valid:
        add_smart_notification("critical", "Fallo Biométrico", f"El conductor {driver['name']} falló la validación facial aleatoria.")
    else:
        add_smart_notification("operational", "Biometría Validada", f"Identidad confirmada para {driver['name']} ({int(req.face_match_score*100)}%).")
    return {"status": "ok", "verified": is_valid, "score": req.face_match_score}

@app.post("/api/security/panic")
def trigger_panic(req: PanicAlertRequest):
    driver = drivers_db.get(req.driver_id)
    if not driver:
        raise HTTPException(status_code=404, detail="Conductor no encontrado")
    driver["panic_active"] = True
    add_smart_notification("critical", "ALERTA DE PÁNICO ACTIVA", f"Central notificada en ({req.lat}, {req.lng}): {req.reason}")
    return {"status": "emergency_dispatched", "driver_id": req.driver_id, "coords": [req.lat, req.lng]}

@app.post("/api/security/panic/reset/{driver_id}")
def reset_panic(driver_id: str):
    driver = drivers_db.get(driver_id)
    if not driver:
        raise HTTPException(status_code=404, detail="Conductor no encontrado")
    driver["panic_active"] = False
    driver["route_deviation"] = False
    return {"status": "reset_ok"}

# --- ENDPOINTS REQUERIMIENTO 2: CENTRO DE NOTIFICACIONES UNIFICADO ---
@app.get("/api/notifications")
def get_notifications(category: Optional[str] = None):
    filtered = [
        n for n in notifications_db
        if notification_preferences.get(n["category"], True)
        and (category is None or category == "all" or n["category"] == category)
    ]
    return {"preferences": notification_preferences, "items": filtered}

@app.post("/api/notifications")
def create_notification(req: NotificationCreate):
    if req.category not in ["critical", "operational", "promo"]:
        raise HTTPException(status_code=400, detail="Categoría inválida")
    notif = add_smart_notification(req.category, req.title, req.message)
    return notif

@app.put("/api/notifications/preferences")
def update_preferences(prefs: NotificationPrefsUpdate):
    notification_preferences["critical"] = prefs.critical
    notification_preferences["operational"] = prefs.operational
    notification_preferences["promo"] = prefs.promo
    return {"status": "updated", "preferences": notification_preferences}

@app.post("/api/notifications/read-all")
def mark_all_read():
    for n in notifications_db:
        n["read"] = True
    return {"status": "all_read"}

# --- ENDPOINTS REQUERIMIENTO 3: GEOLOCALIZACIÓN RESILIENTE Y DEAD RECKONING ---
@app.post("/api/geo/sync-batch")
def sync_offline_gps(req: GPSSyncBatchRequest):
    driver = drivers_db.get(req.driver_id)
    if not driver:
        raise HTTPException(status_code=404, detail="Conductor no encontrado")
    if not req.coordinates:
        return {"status": "empty_batch"}

    sorted_coords = sorted(req.coordinates, key=lambda c: c.timestamp)
    latest = sorted_coords[-1]
    driver["lat"] = latest.lat
    driver["lng"] = latest.lng
    driver["speed_mps"] = latest.speed_mps
    driver["heading_deg"] = latest.heading_deg
    driver["offline_buffer_synced"] += len(sorted_coords)

    dist = haversine_meters(EXPECTED_ROUTE_CENTER["lat"], EXPECTED_ROUTE_CENTER["lng"], latest.lat, latest.lng)
    if dist > MAX_ALLOWED_DEVIATION_METERS:
        driver["route_deviation"] = True
        add_smart_notification("critical", "Desvío de Ruta Detectado", f"Vehículo a {int(dist)}m fuera del corredor autorizado.")
    else:
        driver["route_deviation"] = False

    return {
        "status": "synced",
        "processed_points": len(sorted_coords),
        "latest_position": {"lat": latest.lat, "lng": latest.lng},
        "deviation_meters": round(dist, 1),
        "route_deviation": driver["route_deviation"]
    }

@app.get("/api/geo/predict/{driver_id}")
def get_dead_reckoning_prediction(driver_id: str, dt_seconds: float = 5.0):
    driver = drivers_db.get(driver_id)
    if not driver:
        raise HTTPException(status_code=404, detail="Conductor no encontrado")
    prediction = predict_dead_reckoning(
        driver["lat"], driver["lng"], driver["speed_mps"], driver["heading_deg"], dt_seconds
    )
    return {"driver_id": driver_id, "last_known": {"lat": driver["lat"], "lng": driver["lng"]}, **prediction}