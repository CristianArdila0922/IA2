# inDrive (demo educativa)

## Estructura
indrive/
├── backend/   -> app.py (Flask), requirements.txt
├── frontend/  -> index.html, styles.css, app.js
└── .vscode/   -> launch.json (depuración), extensions.json

## Ejecutar en Visual Studio Code
1. Archivo > Abrir carpeta... > selecciona `indrive`.
2. Terminal > Nueva terminal (Ctrl+Ñ) y ejecuta:
   Windows:
       cd backend
       python -m venv ..\.venv
       ..\.venv\Scripts\activate
       pip install -r requirements.txt
   macOS/Linux:
       cd backend
       python3 -m venv ../.venv
       source ../.venv/bin/activate
       pip install -r requirements.txt
3. Presiona F5 (configuración "inDrive: backend Flask") o ejecuta `python app.py`.
4. Abre http://localhost:5000 en el navegador.
