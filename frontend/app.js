const API_BASE = "http://localhost:8000/api";
const DRIVER_ID = "DRV-001";

let isOnline = true;
let currentFilter = "all";
let currentLat = 4.6097;
let currentLng = -74.0817;
let headingDeg = 45.0;
let speedMps = 11.0;
let isPredictedMode = false;
let radarPulseRadius = 0;
let trailPoints = [{ lat: 4.6097, lng: -74.0817 }];
let offlineGpsCache = JSON.parse(localStorage.getItem("indrive_gps_cache") || "[]");

// Estado local de respaldo por si el backend no está encendido
let mockState = {
    driver: {
        name: "Carlos Mendoza",
        vehicle: "Chevrolet Onix • ABC-123",
        verified: true,
        panic_active: false,
        route_deviation: false
    },
    preferences: { critical: true, operational: true, promo: false },
    notifications: [
        { category: "critical", title: "Geocerca Activa", message: "Monitoreo satelital iniciado en corredor principal.", count: 1, timestamp: "09:30" },
        { category: "operational", title: "Sincronización Lista", message: "Telemetría vinculada con central operativa.", count: 1, timestamp: "09:31" }
    ]
};

document.addEventListener("DOMContentLoaded", () => {
    updateCacheBadge();
    startRadarLoop();
    refreshAll();
    setInterval(refreshAll, 4000);
});

document.getElementById("toggle-network-btn").addEventListener("click", async () => {
    isOnline = !isOnline;
    const pill = document.getElementById("network-indicator");
    const statusText = pill.querySelector(".status-text");
    const btn = document.getElementById("toggle-network-btn");

    if (isOnline) {
        statusText.textContent = "Señal GPS Óptima";
        pill.className = "status-pill online";
        btn.textContent = "Simular Pérdida de Señal";
        document.getElementById("tracking-mode").textContent = "GPS Directo";
        isPredictedMode = false;
        await syncOfflineCache();
    } else {
        statusText.textContent = "Sin Cobertura (Dead Reckoning)";
        pill.className = "status-pill offline";
        btn.textContent = "Restaurar Señal";
        document.getElementById("tracking-mode").textContent = "Dead Reckoning";
        isPredictedMode = true;
    }
});

async function refreshAll() {
    if (!isOnline) return;
    try {
        const drvRes = await fetch(`${API_BASE}/driver/${DRIVER_ID}`);
        if (!drvRes.ok) throw new Error("Offline");
        const driver = await drvRes.json();
        updateDriverUI(driver);
        await loadNotifications();
    } catch {
        updateDriverUI(mockState.driver);
        renderNotifications(mockState.notifications);
    }
}

function updateDriverUI(driver) {
    const activeName = activeMatchedDriver ? activeMatchedDriver.name : driver.name;
    const activeVehicle = activeMatchedDriver ? activeMatchedDriver.vehicle : driver.vehicle;
    const activePlate = activeMatchedDriver ? activeMatchedDriver.plate : "ABC-123";
    const activeInitials = activeMatchedDriver
        ? (activeMatchedDriver.initials || activeMatchedDriver.name.slice(0, 2).toUpperCase())
        : "CM";

    document.getElementById("drv-avatar").textContent = activeInitials;
    document.getElementById("drv-name").textContent = activeName;
    document.getElementById("drv-vehicle").textContent = activeVehicle;
    document.getElementById("drv-plate").textContent = activePlate;

    const badge = document.getElementById("driver-verified-badge");
    badge.textContent = driver.verified ? "● Biometría Activa" : "⚠ Identidad No Verificada";
    badge.className = driver.verified ? "tag tag-success" : "tag tag-danger";

    const routeEl = document.getElementById("route-status");
    if (driver.panic_active) {
        routeEl.textContent = "EMERGENCIA ACTIVA";
        routeEl.className = "text-danger";
    } else if (driver.route_deviation) {
        routeEl.textContent = "DESVÍO DE RUTA (+600m)";
        routeEl.className = "text-danger";
    } else if (activeMatchedDriver) {
        routeEl.textContent = "En camino a recogida";
        routeEl.className = "text-ok";
    } else {
        routeEl.textContent = "En ruta autorizada";
        routeEl.className = "text-ok";
    }
}
async function runBiometricCheck(score) {
    try {
        await fetch(`${API_BASE}/security/biometric`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ driver_id: DRIVER_ID, face_match_score: score })
        });
    } catch {
        mockState.driver.verified = score >= 0.8;
        if (!mockState.driver.verified) {
            pushMockNotif("critical", "Alerta Biométrica", "Coincidencia facial baja (45%). Posible suplantación.");
        }
    }
    refreshAll();
}

async function triggerPanic() {
    try {
        await fetch(`${API_BASE}/security/panic`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ driver_id: DRIVER_ID, lat: currentLat, lng: currentLng })
        });
    } catch {
        mockState.driver.panic_active = true;
        pushMockNotif("critical", "BOTÓN DE PÁNICO ACTIVADO", `Coordenadas enviadas a patrulla cercana (${currentLat.toFixed(4)}, ${currentLng.toFixed(4)}).`);
    }
    refreshAll();
}

async function resetSecurity() {
    try {
        await fetch(`${API_BASE}/security/panic/reset/${DRIVER_ID}`, { method: "POST" });
    } catch {
        mockState.driver.panic_active = false;
        mockState.driver.route_deviation = false;
        mockState.driver.verified = true;
    }
    currentLat = 4.6097;
    currentLng = -74.0817;
    trailPoints = [{ lat: currentLat, lng: currentLng }];
    document.getElementById("lat-val").textContent = currentLat.toFixed(6);
    document.getElementById("lng-val").textContent = currentLng.toFixed(6);
    refreshAll();
}

async function simulateMovement(forceDeviation) {
    currentLat += forceDeviation ? 0.0065 : 0.0005;
    currentLng += forceDeviation ? 0.0065 : 0.0005;

    const point = {
        lat: Number(currentLat.toFixed(6)),
        lng: Number(currentLng.toFixed(6)),
        speed_mps: speedMps,
        heading_deg: headingDeg,
        timestamp: Date.now() / 1000
    };

    document.getElementById("lat-val").textContent = point.lat.toFixed(6);
    document.getElementById("lng-val").textContent = point.lng.toFixed(6);

    if (isOnline) {
        isPredictedMode = false;
        trailPoints.push({ lat: point.lat, lng: point.lng });
        if (trailPoints.length > 20) trailPoints.shift();
        await sendCoordinatesBatch([point]);
        if (forceDeviation) {
            mockState.driver.route_deviation = true;
            pushMockNotif("critical", "Desvío Detectado", "El vehículo salió +600m del corredor autorizado.");
        }
        refreshAll();
    } else {
        isPredictedMode = true;
        offlineGpsCache.push(point);
        localStorage.setItem("indrive_gps_cache", JSON.stringify(offlineGpsCache));
        updateCacheBadge();
        const predicted = predictLocalDeadReckoning(point, 5.0);
        trailPoints.push({ lat: predicted.lat, lng: predicted.lng });
        if (trailPoints.length > 20) trailPoints.shift();
    }
}

function predictLocalDeadReckoning(point, dtSeconds) {
    const R = 6371000.0;
    const dist = point.speed_mps * dtSeconds;
    const brng = (point.heading_deg * Math.PI) / 180;
    const lat1 = (point.lat * Math.PI) / 180;
    const lon1 = (point.lng * Math.PI) / 180;

    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(dist / R) +
        Math.cos(lat1) * Math.sin(dist / R) * Math.cos(brng));
    const lon2 = lon1 + Math.atan2(Math.sin(brng) * Math.sin(dist / R) * Math.cos(lat1),
        Math.cos(dist / R) - Math.sin(lat1) * Math.sin(lat2));

    return { lat: (lat2 * 180) / Math.PI, lng: (lon2 * 180) / Math.PI };
}

async function syncOfflineCache() {
    if (offlineGpsCache.length === 0) return;
    await sendCoordinatesBatch(offlineGpsCache);
    offlineGpsCache = [];
    localStorage.removeItem("indrive_gps_cache");
    updateCacheBadge();
    refreshAll();
}

async function sendCoordinatesBatch(coords) {
    try {
        await fetch(`${API_BASE}/geo/sync-batch`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ driver_id: DRIVER_ID, coordinates: coords })
        });
    } catch { /* Modo local activo */ }
}

function updateCacheBadge() {
    document.getElementById("cache-badge").textContent = `Caché: ${offlineGpsCache.length} pts`;
}

// RADAR ANIMADO EN CANVAS
function startRadarLoop() {
    const canvas = document.getElementById("mapCanvas");
    const ctx = canvas.getContext("2d");
    let sweepAngle = 0;

    const toCanvasCoords = (lat, lng, cx, cy) => {
        const px = Math.max(36, Math.min(canvas.width - 36, cx + (lng - (-74.0817)) * 24000));
        const py = Math.max(36, Math.min(canvas.height - 36, cy - (lat - 4.6097) * 24000));
        return { px, py };
    };

    const drawPillLabel = (text, x, y, bgColor, textColor = "#f8fafc", borderColor = "rgba(255,255,255,0.14)") => {
        ctx.font = "600 10px 'JetBrains Mono', monospace";
        const padX = 7;
        const w = ctx.measureText(text).width + padX * 2;
        const h = 18;
        const rx = Math.min(canvas.width - w - 8, Math.max(8, x));
        const ry = Math.min(canvas.height - h - 8, Math.max(8, y));

        ctx.fillStyle = bgColor;
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(rx, ry, w, h, 5);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = textColor;
        ctx.fillText(text, rx + padX, ry + 12);
    };

    function render() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const cx = canvas.width / 2;
        const cy = canvas.height / 2;

        // 1. Base de asfalto urbano
        ctx.fillStyle = "#070c14";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // 2. Manzanas irregulares y zonas verdes tipo parque
        const cols = [20, 128, 236, 344, 452, 560];
        const rows = [18, 92, 166];
        const bw = 88;
        const bh = 54;

        rows.forEach((ry, rIdx) => {
            cols.forEach((rx, cIdx) => {
                const isPark = (rIdx === 1 && cIdx === 1) || (rIdx === 0 && cIdx === 4);
                ctx.fillStyle = isPark ? "rgba(16, 185, 129, 0.08)" : "#0e1726";
                ctx.strokeStyle = isPark ? "rgba(52, 211, 153, 0.16)" : "rgba(255, 255, 255, 0.03)";
                ctx.lineWidth = 1;

                ctx.beginPath();
                ctx.roundRect(rx, ry, bw, bh, 9);
                ctx.fill();
                ctx.stroke();

                if (isPark) {
                    ctx.fillStyle = "rgba(52, 211, 153, 0.45)";
                    ctx.font = "600 9px 'Plus Jakarta Sans', sans-serif";
                    ctx.fillText("PARQUE", rx + 10, ry + 16);
                }
            });
        });

        // 3. Calles secundarias y avenidas principales
        ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
        ctx.lineWidth = 1.5;
        [82, 156, 230].forEach(y => {
            ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(canvas.width, y); ctx.stroke();
        });
        [118, 226, 334, 442, 550].forEach(x => {
            ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, canvas.height); ctx.stroke();
        });

        // Ejes principales con línea central punteada
        ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(0, cy); ctx.lineTo(canvas.width, cy);
        ctx.moveTo(cx, 0); ctx.lineTo(cx, canvas.height);
        ctx.stroke();

        ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
        ctx.setLineDash([5, 7]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, cy); ctx.lineTo(canvas.width, cy);
        ctx.moveTo(cx, 0); ctx.lineTo(cx, canvas.height);
        ctx.stroke();
        ctx.setLineDash([]);

        // Rotonda central sutil
        ctx.beginPath();
        ctx.arc(cx, cy, 18, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
        ctx.lineWidth = 2;
        ctx.stroke();

        // Nombres de vías
        ctx.fillStyle = "rgba(148, 163, 184, 0.45)";
        ctx.font = "600 9px 'JetBrains Mono', monospace";
        ctx.fillText("CL 93 • CORREDOR", 14, cy - 8);
        ctx.fillText("KR 15 • NORTE", cx + 8, 16);

        // 4. Barrido de radar giratorio sutil
        sweepAngle = (sweepAngle + 0.018) % (Math.PI * 2);
        const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, 130);
        grad.addColorStop(0, isPanicActive ? "rgba(244, 63, 94, 0.14)" : "rgba(181, 248, 42, 0.08)");
        grad.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, 130, sweepAngle, sweepAngle + 0.45);
        ctx.closePath();
        ctx.fill();

        const routeColor = activeMatchedDriver?.color || "#b5f82a";

        // 5. Ruta completa del conductor + marcadores Origen y Destino
        if (activeRoute.length > 1) {
            ctx.beginPath();
            activeRoute.forEach((pt, idx) => {
                const { px, py } = toCanvasCoords(pt.lat, pt.lng, cx, cy);
                if (idx === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            });
            ctx.strokeStyle = "rgba(255, 255, 255, 0.26)";
            ctx.setLineDash([6, 6]);
            ctx.lineWidth = 3;
            ctx.stroke();
            ctx.setLineDash([]);

            const startC = toCanvasCoords(activeRoute[0].lat, activeRoute[0].lng, cx, cy);
            const endPt = activeRoute[activeRoute.length - 1];
            const endC = toCanvasCoords(endPt.lat, endPt.lng, cx, cy);

            // Origen
            ctx.beginPath();
            ctx.arc(startC.px, startC.py, 5, 0, Math.PI * 2);
            ctx.fillStyle = "#34d399";
            ctx.fill();

            // Destino con halo y cápsula
            ctx.beginPath();
            ctx.arc(endC.px, endC.py, 10, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(244, 63, 94, 0.22)";
            ctx.fill();

            ctx.beginPath();
            ctx.arc(endC.px, endC.py, 5.5, 0, Math.PI * 2);
            ctx.fillStyle = "#f43f5e";
            ctx.fill();

            drawPillLabel("DESTINO", endC.px + 10, endC.py - 9, "rgba(15, 23, 42, 0.92)", "#fda4af", "rgba(244, 63, 94, 0.4)");
        }

        // 6. Estela del recorrido realizado
        if (trailPoints.length > 1) {
            ctx.beginPath();
            trailPoints.forEach((pt, idx) => {
                const { px, py } = toCanvasCoords(pt.lat, pt.lng, cx, cy);
                if (idx === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            });
            ctx.strokeStyle = isPanicActive ? "#f43f5e" : (isPredictedMode ? "#38bdf8" : routeColor);
            ctx.lineWidth = 3.5;
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.stroke();
        }

        // 7. Vehículo actual con pulso y cono de dirección
        const lastPt = trailPoints[trailPoints.length - 1] || { lat: currentLat, lng: currentLng };
        const { px, py } = toCanvasCoords(lastPt.lat, lastPt.lng, cx, cy);
        const activeColor = isPanicActive ? "#f43f5e" : (isPredictedMode ? "#38bdf8" : routeColor);

        radarPulseRadius = (radarPulseRadius + 0.45) % 28;
        ctx.beginPath();
        ctx.arc(px, py, radarPulseRadius, 0, Math.PI * 2);
        ctx.strokeStyle = isPanicActive
            ? `rgba(244, 63, 94, ${1 - radarPulseRadius / 28})`
            : (isPredictedMode
                ? `rgba(56, 189, 248, ${1 - radarPulseRadius / 28})`
                : `${activeColor}88`);
        ctx.lineWidth = 2;
        ctx.stroke();

        // Cono de rumbo hacia el noreste/dirección del vehículo
        const brngRad = ((headingDeg - 90) * Math.PI) / 180;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.arc(px, py, 20, brngRad - 0.35, brngRad + 0.35);
        ctx.closePath();
        ctx.fillStyle = isPanicActive ? "rgba(244, 63, 94, 0.25)" : "rgba(181, 248, 42, 0.22)";
        ctx.fill();

        // Punto central
        ctx.beginPath();
        ctx.arc(px, py, 7, 0, Math.PI * 2);
        ctx.fillStyle = activeColor;
        ctx.fill();
        ctx.strokeStyle = "#070c14";
        ctx.lineWidth = 2;
        ctx.stroke();

        const labelName = activeMatchedDriver ? activeMatchedDriver.name.split(" ")[0].toUpperCase() : "VEHÍCULO";
        const modeTag = isPanicActive ? "SOS" : (isPredictedMode ? "DR" : "GPS");
        drawPillLabel(
            `${labelName} • ${modeTag}`,
            px + 13,
            py - 9,
            "rgba(15, 23, 42, 0.92)",
            "#f8fafc",
            `${activeColor}66`
        );

        requestAnimationFrame(render);
    }
    render();
}

async function loadNotifications() {
    const res = await fetch(`${API_BASE}/notifications?category=${currentFilter}`);
    const data = await res.json();
    document.getElementById("pref-critical").checked = data.preferences.critical;
    document.getElementById("pref-operational").checked = data.preferences.operational;
    document.getElementById("pref-promo").checked = data.preferences.promo;
    renderNotifications(data.items);
}

function renderNotifications(items) {
    const list = document.getElementById("notifications-list");
    list.innerHTML = "";
    const filtered = items.filter(item => {
        if (!mockState.preferences[item.category]) return false;
        return currentFilter === "all" || item.category === currentFilter;
    });

    filtered.forEach(item => {
        const li = document.createElement("li");
        li.className = `notif-item ${item.category}`;
        const badgeCount = item.count > 1 ? `<span class="notif-count">x${item.count}</span>` : "";
        li.innerHTML = `
            <div>
                <div class="notif-title">${item.title}${badgeCount}</div>
                <p class="notif-msg">${item.message}</p>
            </div>
            <span class="notif-time">${item.timestamp}</span>
        `;
        list.appendChild(li);
    });
}

async function updatePreferences() {
    const prefs = {
        critical: document.getElementById("pref-critical").checked,
        operational: document.getElementById("pref-operational").checked,
        promo: document.getElementById("pref-promo").checked
    };
    mockState.preferences = prefs;
    try {
        await fetch(`${API_BASE}/notifications/preferences`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(prefs)
        });
    } catch { /* Modo local */ }
    refreshAll();
}

function setFilter(cat, btn) {
    currentFilter = cat;
    document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
    btn.classList.add("active");
    refreshAll();
}

function pushMockNotif(category, title, message) {
    const now = new Date().toTimeString().slice(0, 5);
    const existing = mockState.notifications.find(n => n.title === title);
    if (existing) {
        existing.count += 1;
        existing.timestamp = now;
    } else {
        mockState.notifications.unshift({ category, title, message, count: 1, timestamp: now });
    }
}

async function simulateSpamNotifications() {
    try {
        for (let i = 0; i < 3; i++) {
            await fetch(`${API_BASE}/notifications`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    category: "operational",
                    title: "Actualización de Tarifa Dinámica",
                    message: "Alta demanda detectada en tu zona actual."
                })
            });
        }
    } catch {
        for (let i = 0; i < 3; i++) {
            pushMockNotif("operational", "Actualización de Tarifa Dinámica", "Alta demanda detectada en tu zona actual.");
        }
    }
    refreshAll();
}

async function markAllRead() {
    try {
        await fetch(`${API_BASE}/notifications/read-all`, { method: "POST" });
    } catch {
        mockState.notifications = [];
    }
    refreshAll();
}



// BASE DE DATOS SIMULADA DE CONDUCTORES DISPONIBLES
const DRIVERS_DB = [
    {
        id: "DRV-102",
        name: "Luisa Fernanda Mora",
        initials: "LM",
        vehicle: "Kia Rio",
        plate: "JKL-456",
        category: "Comfort",
        rating: "4.96",
        eta: "3 min (1.1 km)",
        color: "#b5f82a",
        lat: 4.6097,
        lng: -74.0817,
        route: [
            { lat: 4.6097, lng: -74.0817 },
            { lat: 4.6105, lng: -74.0812 },
            { lat: 4.6114, lng: -74.0804 },
            { lat: 4.6122, lng: -74.0793 },
            { lat: 4.6131, lng: -74.0785 }
        ]
    },
    {
        id: "DRV-108",
        name: "Andrés Felipe Rojas",
        initials: "AR",
        vehicle: "Renault Duster",
        plate: "PQR-789",
        category: "XL",
        rating: "4.89",
        eta: "5 min (1.9 km)",
        color: "#38bdf8",
        lat: 4.6097,
        lng: -74.0817,
        route: [
            { lat: 4.6097, lng: -74.0817 },
            { lat: 4.6091, lng: -74.0826 },
            { lat: 4.6083, lng: -74.0835 },
            { lat: 4.6076, lng: -74.0846 },
            { lat: 4.6069, lng: -74.0858 }
        ]
    },
    {
        id: "DRV-115",
        name: "Valentina Ortiz",
        initials: "VO",
        vehicle: "Yamaha NMAX 155",
        plate: "XYZ-32A",
        category: "Moto",
        rating: "4.99",
        eta: "2 min (0.7 km)",
        color: "#f472b6",
        lat: 4.6097,
        lng: -74.0817,
        route: [
            { lat: 4.6097, lng: -74.0817 },
            { lat: 4.6103, lng: -74.0823 },
            { lat: 4.6111, lng: -74.0829 },
            { lat: 4.6118, lng: -74.0837 },
            { lat: 4.6125, lng: -74.0844 }
        ]
    },
    {
        id: "DRV-121",
        name: "Diego Alejandro Gómez",
        initials: "DG",
        vehicle: "Nissan Versa",
        plate: "MNO-654",
        category: "Comfort",
        rating: "4.92",
        eta: "4 min (1.5 km)",
        color: "#fbbf24",
        lat: 4.6097,
        lng: -74.0817,
        route: [
            { lat: 4.6097, lng: -74.0817 },
            { lat: 4.6089, lng: -74.0810 },
            { lat: 4.6081, lng: -74.0801 },
            { lat: 4.6074, lng: -74.0792 },
            { lat: 4.6067, lng: -74.0782 }
        ]
    }
];

let activeRoute = [...DRIVERS_DB[0].route];
let routeStepIndex = 0;

function setDriverRoute(driver) {
    if (driver && Array.isArray(driver.route) && driver.route.length > 0) {
        activeRoute = driver.route.map(p => ({ ...p }));
        routeStepIndex = 0;
        currentLat = activeRoute[0].lat;
        currentLng = activeRoute[0].lng;
        trailPoints = [{ lat: currentLat, lng: currentLng }];
        document.getElementById("lat-val").textContent = currentLat.toFixed(6);
        document.getElementById("lng-val").textContent = currentLng.toFixed(6);
    }
}

function pickNextDriverFromQueue(pickup = "", dropoff = "") {
    if (!candidateQueue.length) {
        candidateQueue = [...DRIVERS_DB];
    }
    activeMatchedDriver = candidateQueue.shift();
    setDriverRoute(activeMatchedDriver);
    renderMatchedDriver(activeMatchedDriver, currentOfferedFare, "Oferta enviada");

    const pText = pickup || document.getElementById("pickup-input").value;
    const dText = dropoff || document.getElementById("dropoff-input").value;
    pushMockNotif(
        "operational",
        `Conductor encontrado: ${activeMatchedDriver.name}`,
        `${activeMatchedDriver.vehicle} (${activeMatchedDriver.plate}) • ${pText} → ${dText}`
    );
    refreshAll();
}

function acceptMatchedDriver() {
    if (!activeMatchedDriver) return;

    document.getElementById("match-status").textContent = "En camino";

    const initials = activeMatchedDriver.initials || activeMatchedDriver.name.slice(0, 2).toUpperCase();
    document.getElementById("drv-avatar").textContent = initials;
    document.getElementById("drv-name").textContent = activeMatchedDriver.name;
    document.getElementById("drv-vehicle").textContent = activeMatchedDriver.vehicle;
    document.getElementById("drv-plate").textContent = activeMatchedDriver.plate;

    setDriverRoute(activeMatchedDriver);

    pushMockNotif(
        "critical",
        `Viaje confirmado con ${activeMatchedDriver.name}`,
        `Ruta cargada en mapa • Tarifa: $${currentOfferedFare.toLocaleString("es-CO")} COP • ETA ${activeMatchedDriver.eta}.`
    );

    refreshAll();
}

async function simulateMovement(forceDeviation) {
    if (forceDeviation) {
        currentLat += 0.0055;
        currentLng += 0.0055;
    } else if (activeRoute.length > 0) {
        routeStepIndex = Math.min(routeStepIndex + 1, activeRoute.length - 1);
        const target = activeRoute[routeStepIndex];
        currentLat = target.lat;
        currentLng = target.lng;
    } else {
        currentLat += 0.0005;
        currentLng += 0.0005;
    }

    const point = {
        lat: Number(currentLat.toFixed(6)),
        lng: Number(currentLng.toFixed(6)),
        speed_mps: speedMps,
        heading_deg: headingDeg,
        timestamp: Date.now() / 1000
    };

    document.getElementById("lat-val").textContent = point.lat.toFixed(6);
    document.getElementById("lng-val").textContent = point.lng.toFixed(6);

    if (isOnline) {
        isPredictedMode = false;
        trailPoints.push({ lat: point.lat, lng: point.lng });
        if (trailPoints.length > 25) trailPoints.shift();
        await sendCoordinatesBatch([point]);
        if (forceDeviation) {
            mockState.driver.route_deviation = true;
            pushMockNotif("critical", "Desvío Detectado", "El vehículo salió de la ruta asignada del conductor.");
        }
        refreshAll();
    } else {
        isPredictedMode = true;
        offlineGpsCache.push(point);
        localStorage.setItem("indrive_gps_cache", JSON.stringify(offlineGpsCache));
        updateCacheBadge();
        const predicted = predictLocalDeadReckoning(point, 5.0);
        trailPoints.push({ lat: predicted.lat, lng: predicted.lng });
        if (trailPoints.length > 25) trailPoints.shift();
    }
}

async function resetSecurity() {
    try {
        await fetch(`${API_BASE}/security/panic/reset/${DRIVER_ID}`, { method: "POST" });
    } catch {
        mockState.driver.panic_active = false;
        mockState.driver.route_deviation = false;
        mockState.driver.verified = true;
    }
    activeMatchedDriver = null;
    activeRoute = [...DRIVERS_DB[0].route];
    routeStepIndex = 0;
    currentLat = 4.6097;
    currentLng = -74.0817;
    trailPoints = [{ lat: currentLat, lng: currentLng }];
    document.getElementById("lat-val").textContent = currentLat.toFixed(6);
    document.getElementById("lng-val").textContent = currentLng.toFixed(6);
    refreshAll();
}

function startRadarLoop() {
    const canvas = document.getElementById("mapCanvas");
    const ctx = canvas.getContext("2d");

    const toCanvasCoords = (lat, lng, cx, cy) => {
        const px = Math.max(24, Math.min(canvas.width - 24, cx + (lng - (-74.0817)) * 22000));
        const py = Math.max(24, Math.min(canvas.height - 24, cy - (lat - 4.6097) * 22000));
        return { px, py };
    };

    function render() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const cx = canvas.width / 2;
        const cy = canvas.height / 2;

        // Fondo de mapa urbano (manzanas y calles)
        ctx.fillStyle = "#090e16";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const blockW = 64;
        const blockH = 44;
        ctx.fillStyle = "#101927";
        for (let gx = 12; gx < canvas.width - 16; gx += blockW + 14) {
            for (let gy = 12; gy < canvas.height - 16; gy += blockH + 14) {
                ctx.beginPath();
                ctx.roundRect(gx, gy, blockW, blockH, 6);
                ctx.fill();
            }
        }

        // Avenidas principales
        ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(0, cy); ctx.lineTo(canvas.width, cy);
        ctx.moveTo(cx, 0); ctx.lineTo(cx, canvas.height);
        ctx.stroke();

        const routeColor = activeMatchedDriver?.color || "#b5f82a";

        // Ruta completa asignada al conductor
        if (activeRoute.length > 1) {
            ctx.beginPath();
            activeRoute.forEach((pt, idx) => {
                const { px, py } = toCanvasCoords(pt.lat, pt.lng, cx, cy);
                if (idx === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            });
            ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
            ctx.setLineDash([6, 6]);
            ctx.lineWidth = 3;
            ctx.stroke();
            ctx.setLineDash([]);

            // Marcador Origen (A) y Destino (B) de la ruta del conductor
            const startC = toCanvasCoords(activeRoute[0].lat, activeRoute[0].lng, cx, cy);
            const endPt = activeRoute[activeRoute.length - 1];
            const endC = toCanvasCoords(endPt.lat, endPt.lng, cx, cy);

            ctx.beginPath();
            ctx.arc(startC.px, startC.py, 5, 0, Math.PI * 2);
            ctx.fillStyle = "#34d399";
            ctx.fill();

            ctx.beginPath();
            ctx.arc(endC.px, endC.py, 6, 0, Math.PI * 2);
            ctx.fillStyle = "#f43f5e";
            ctx.fill();
            ctx.fillStyle = "#e2e8f0";
            ctx.font = "600 10px 'JetBrains Mono', monospace";
            ctx.fillText("DESTINO", endC.px + 9, endC.py + 3);
        }

        // Tramo recorrido (estela sólida)
        if (trailPoints.length > 1) {
            ctx.beginPath();
            trailPoints.forEach((pt, idx) => {
                const { px, py } = toCanvasCoords(pt.lat, pt.lng, cx, cy);
                if (idx === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            });
            ctx.strokeStyle = isPredictedMode ? "#38bdf8" : routeColor;
            ctx.lineWidth = 3.5;
            ctx.stroke();
        }

        // Vehículo actual
        const lastPt = trailPoints[trailPoints.length - 1] || { lat: currentLat, lng: currentLng };
        const { px, py } = toCanvasCoords(lastPt.lat, lastPt.lng, cx, cy);
        const activeColor = isPredictedMode ? "#38bdf8" : routeColor;

        radarPulseRadius = (radarPulseRadius + 0.45) % 26;
        ctx.beginPath();
        ctx.arc(px, py, radarPulseRadius, 0, Math.PI * 2);
        ctx.strokeStyle = isPredictedMode
            ? `rgba(56, 189, 248, ${1 - radarPulseRadius / 26})`
            : `${activeColor}88`;
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(px, py, 7, 0, Math.PI * 2);
        ctx.fillStyle = activeColor;
        ctx.fill();

        const labelName = activeMatchedDriver ? activeMatchedDriver.name.split(" ")[0].toUpperCase() : "VEHÍCULO";
        ctx.fillStyle = "#f8fafc";
        ctx.font = "600 11px 'JetBrains Mono', monospace";
        ctx.fillText(`${labelName} • ${isPredictedMode ? "DR" : "GPS"}`, px + 13, py + 4);

        requestAnimationFrame(render);
    }
    render();
}

let candidateQueue = [];
let activeMatchedDriver = null;
let currentOfferedFare = 28500;

async function requestDriverMatch(event) {
    event.preventDefault();
    const pickup = document.getElementById("pickup-input").value.trim();
    const dropoff = document.getElementById("dropoff-input").value.trim();
    const category = document.getElementById("category-select").value;
    currentOfferedFare = Number(document.getElementById("fare-input").value) || 28500;

    // Intenta consultar tu backend si existe endpoint de conductores
    try {
        const res = await fetch(`${API_BASE}/drivers/available?category=${encodeURIComponent(category)}`);
        if (!res.ok) throw new Error("No backend drivers route");
        const data = await res.json();
        candidateQueue = Array.isArray(data) && data.length ? data : [...DRIVERS_DB];
    } catch {
        const matchingCat = DRIVERS_DB.filter(d => d.category === category);
        const others = DRIVERS_DB.filter(d => d.category !== category);
        candidateQueue = [...matchingCat, ...others];
    }

    document.getElementById("db-drivers-count").textContent = `BD: ${DRIVERS_DB.length} conductores listos`;
    pickNextDriverFromQueue(pickup, dropoff);
}

function pickNextDriverFromQueue(pickup = "", dropoff = "") {
    if (!candidateQueue.length) {
        candidateQueue = [...DRIVERS_DB];
    }
    activeMatchedDriver = candidateQueue.shift();
    renderMatchedDriver(activeMatchedDriver, currentOfferedFare, "Oferta enviada");

    const pText = document.getElementById("pickup-input").value;
    const dText = document.getElementById("dropoff-input").value;
    pushMockNotif(
        "operational",
        `Conductor encontrado: ${activeMatchedDriver.name}`,
        `${activeMatchedDriver.vehicle} (${activeMatchedDriver.plate}) • ${pText} → ${dText}`
    );
    refreshAll();
}

function cycleAnotherDriver() {
    pickNextDriverFromQueue();
}

function acceptMatchedDriver() {
    if (!activeMatchedDriver) return;

    // 1. Actualiza estado de la tarjeta de abajo
    document.getElementById("match-status").textContent = "En camino";

    // 2. Pasa el conductor aceptado al módulo 01 (Seguridad & Biometría)
    const initials = activeMatchedDriver.initials || activeMatchedDriver.name.slice(0, 2).toUpperCase();
    document.getElementById("drv-avatar").textContent = initials;
    document.getElementById("drv-name").textContent = activeMatchedDriver.name;
    document.getElementById("drv-vehicle").textContent = activeMatchedDriver.vehicle;
    document.getElementById("drv-plate").textContent = activeMatchedDriver.plate;

    // 3. Mueve el radar hacia las coordenadas del conductor aceptado
    currentLat = activeMatchedDriver.lat;
    currentLng = activeMatchedDriver.lng;
    document.getElementById("lat-val").textContent = currentLat.toFixed(6);
    document.getElementById("lng-val").textContent = currentLng.toFixed(6);
    trailPoints.push({ lat: currentLat, lng: currentLng });

    // 4. Registra la notificación crítica
    pushMockNotif(
        "critical",
        `Viaje confirmado con ${activeMatchedDriver.name}`,
        `Asignado a seguridad • Tarifa: $${currentOfferedFare.toLocaleString("es-CO")} COP • ETA ${activeMatchedDriver.eta}.`
    );

    refreshAll();
}

function renderMatchedDriver(driver, fare, statusLabel) {
    document.getElementById("matched-empty-state").classList.add("hidden");
    document.getElementById("matched-driver-card").classList.remove("hidden");

    document.getElementById("match-avatar").textContent = driver.initials || driver.name.slice(0, 2).toUpperCase();
    document.getElementById("match-name").textContent = driver.name;
    document.getElementById("match-car").innerHTML = `${driver.vehicle} • <span>${driver.plate}</span>`;
    document.getElementById("match-rating").textContent = `★ ${driver.rating}`;
    document.getElementById("match-eta").textContent = driver.eta;
    document.getElementById("match-fare").textContent = `$${fare.toLocaleString("es-CO")}`;
    document.getElementById("match-status").textContent = statusLabel;
}


// CONTROLADOR DE SIRENA Y ALERTA GLOBAL
let isPanicActive = false;
let sirenAudioCtx = null;
let sirenOscillator = null;
let sirenInterval = null;

function startSirenSound() {
    if (sirenAudioCtx) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    sirenAudioCtx = new AudioCtx();
    sirenOscillator = sirenAudioCtx.createOscillator();
    const gainNode = sirenAudioCtx.createGain();

    sirenOscillator.type = "sawtooth";
    sirenOscillator.frequency.setValueAtTime(620, sirenAudioCtx.currentTime);
    gainNode.gain.setValueAtTime(0.08, sirenAudioCtx.currentTime); // Volumen moderado para no aturdir

    sirenOscillator.connect(gainNode);
    gainNode.connect(sirenAudioCtx.destination);
    sirenOscillator.start();

    let highTone = false;
    sirenInterval = setInterval(() => {
        if (!sirenAudioCtx || !sirenOscillator) return;
        highTone = !highTone;
        const targetFreq = highTone ? 920 : 580;
        sirenOscillator.frequency.exponentialRampToValueAtTime(
            targetFreq,
            sirenAudioCtx.currentTime + 0.35
        );
    }, 400);
}

function stopSirenSound() {
    if (sirenInterval) {
        clearInterval(sirenInterval);
        sirenInterval = null;
    }
    if (sirenOscillator) {
        try { sirenOscillator.stop(); } catch {}
        sirenOscillator = null;
    }
    if (sirenAudioCtx) {
        try { sirenAudioCtx.close(); } catch {}
        sirenAudioCtx = null;
    }
}

function setGlobalAlertState(active) {
    isPanicActive = active;
    document.body.classList.toggle("alert-mode", active);
    const banner = document.getElementById("panic-banner");
    const panicBtn = document.getElementById("panic-btn");

    if (banner) {
        banner.classList.toggle("hidden", !active);
    }
    if (panicBtn) {
        panicBtn.textContent = active
            ? "🚨 ALERTA ACTIVA — ENVIANDO GPS EN VIVO"
            : "ACTIVAR PROTOCOLO DE PÁNICO";
    }

    if (active) {
        startSirenSound();
    } else {
        stopSirenSound();
    }
}

// LÓGICA DEL CHATBOT COPILOTO
function toggleChatBot() {
    const win = document.getElementById("chat-window");
    win.classList.toggle("hidden");
    if (!win.classList.contains("hidden")) {
        document.getElementById("chat-input").focus();
    }
}

function appendChatMessage(text, sender = "bot") {
    const container = document.getElementById("chat-messages");
    const div = document.createElement("div");
    div.className = `msg ${sender}`;
    div.textContent = text;
    container.appendChild(div);
    container.scrollTop = container.scrollHeight;
}

function sendQuickPrompt(text) {
    appendChatMessage(text, "user");
    setTimeout(() => appendChatMessage(generateBotReply(text), "bot"), 280);
}

function handleChatSubmit(event) {
    event.preventDefault();
    const input = document.getElementById("chat-input");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    sendQuickPrompt(text);
}

function generateBotReply(rawText) {
    const q = rawText.toLowerCase();
    const drvName = document.getElementById("drv-name")?.textContent || "Carlos Mendoza";
    const drvCar = document.getElementById("drv-vehicle")?.textContent || "Chevrolet Onix";
    const drvPlate = document.getElementById("drv-plate")?.textContent || "ABC-123";
    const routeStatus = document.getElementById("route-status")?.textContent || "En ruta";

    if (q.includes("conductor") || q.includes("quien") || q.includes("quién")) {
        return `El conductor asignado arriba es ${drvName} en ${drvCar} (placa ${drvPlate}). Estado actual: ${routeStatus}.`;
    }
    if (q.includes("seguridad") || q.includes("estado") || q.includes("biometria") || q.includes("biometría")) {
        const bio = document.getElementById("driver-verified-badge")?.textContent || "Activa";
        return `Seguridad en ${bio}. Coordenadas actuales: (${currentLat.toFixed(4)}, ${currentLng.toFixed(4)}) en modo ${isOnline ? "GPS Directo" : "Dead Reckoning"}.`;
    }
    if (q.includes("tarifa") || q.includes("precio") || q.includes("cuanto") || q.includes("cuánto")) {
        return `La oferta activa del viaje está en $${currentOfferedFare.toLocaleString("es-CO")} COP. Puedes subirla +$2.000 desde el módulo 04 si quieres respuesta más rápida.`;
    }
    if (q.includes("piloto") || q.includes("mover") || q.includes("avanzar")) {
        if (!autoPilotTimer) toggleAutoPilot();
        return "Listo, acabo de encender el Auto-Piloto para que el vehículo avance solo por su ruta en el mapa.";
    }
    if (q.includes("panico") || q.includes("pánico") || q.includes("emergencia") || q.includes("ayuda")) {
        triggerPanic();
        return "🚨 Protocolo de pánico activado. Sirenas encendidas y coordenadas enviadas a la central.";
    }
    if (q.includes("reset") || q.includes("calma") || q.includes("apagar")) {
        resetSecurity();
        return "Todo restablecido, parcero. Alertas apagadas y sistema en verde otra vez.";
    }

    return `Copiado. Ahora mismo monitoreamos a ${drvName} (${routeStatus}) en (${currentLat.toFixed(4)}, ${currentLng.toFixed(4)}). Puedes preguntarme por conductor, seguridad, tarifa o decirme "activar auto-piloto".`;
}

function setAutoPilotState(enable) {
    const btn = document.getElementById("autopilot-btn");

    if (autoPilotTimer) {
        clearInterval(autoPilotTimer);
        autoPilotTimer = null;
    }

    if (!enable) {
        if (btn) {
            btn.textContent = "Auto-Piloto";
            btn.classList.remove("btn-autopilot-active");
        }
        return;
    }

    if (btn) {
        btn.textContent = "Detener Piloto";
        btn.classList.add("btn-autopilot-active");
    }

    const stepAutoPilot = () => {
        if (isPanicActive) return;
        if (routeStepIndex >= activeRoute.length - 1) {
            routeStepIndex = 0;
            trailPoints = [{ lat: activeRoute[0].lat, lng: activeRoute[0].lng }];
        }
        simulateMovement(false);
        updateMapHud();
    };

    // Avanza de inmediato al activarlo
    stepAutoPilot();

    // Y sigue avanzando cada 1.2s
    autoPilotTimer = setInterval(stepAutoPilot, 1200);
}

function toggleAutoPilot() {
    setAutoPilotState(!autoPilotTimer);
}
