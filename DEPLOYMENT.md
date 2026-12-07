# Despliegue de CapaClips

La aplicación completa necesita un backend para FFmpeg, `yt-dlp`, procesamiento de medios y funciones de IA. El `Dockerfile` instala y empaqueta FFmpeg y `yt-dlp` dentro de la imagen del backend; quienes usan la web no instalan esos programas en sus dispositivos.

## Arquitectura

- **Cloud Run:** sirve la web y la API desde el mismo origen. La imagen incluye Node.js, FFmpeg y `yt-dlp`.
- **GitHub Pages (opcional):** sirve solo el frontend estático y necesita conectarse a la URL pública del backend de Cloud Run mediante `VITE_API_BASE_URL`.
- La autenticación y los datos de cuenta usan el proyecto de Firebase ya configurado.

## Configuración única de despliegue

1. En Google Cloud, habilita Cloud Run, Cloud Build, Artifact Registry y Secret Manager; configura facturación y permisos para la cuenta de servicio de GitHub Actions.
2. Crea en Secret Manager un secreto llamado `GEMINI_API_KEY` con una clave válida de Gemini. Da a la cuenta de servicio de ejecución de Cloud Run permiso **Secret Manager Secret Accessor** para ese secreto.
3. En los ajustes del repositorio de GitHub, configura:
   - El secreto `GCP_SA_KEY` con las credenciales JSON de la cuenta de servicio de despliegue.
   - La variable `GCP_PROJECT_ID`.
   - Opcionalmente, `GCP_REGION` (por defecto `us-central1`) y `GCP_RUN_SERVICE` (por defecto `capaclip-api`).
4. Ejecuta el workflow **Deploy CapaClip backend to Cloud Run**. El resumen de GitHub Actions muestra la URL del backend y de la web completa.
5. Si también usas GitHub Pages, guarda esa URL como variable de Actions `VITE_API_BASE_URL` y ejecuta el workflow de Pages. El build falla de forma explícita si la variable falta, en vez de publicar una web que no puede procesar clips.
6. Agrega el dominio de la web que uses a los dominios autorizados de Firebase Authentication. Para que cuentas externas a la lista de prueba puedan iniciar sesión y conectar YouTube, completa también la publicación/verificación requerida en Google Auth Platform; el despliegue del contenedor no elimina esa restricción.

Después de esta configuración, los despliegues construyen el contenedor e incluyen las dependencias multimedia automáticamente. No se instala FFmpeg ni `yt-dlp` en el equipo de cada usuario.

## Desarrollo local

`npm run dev` sigue ejecutando el servidor en el equipo de desarrollo y requiere FFmpeg disponible localmente. Para probar el mismo paquete autocontenido que se despliega:

```powershell
docker build -t capaclips .
$env:GEMINI_API_KEY = "REEMPLAZA_CON_TU_CLAVE"
docker run --rm -p 8080:8080 -e "GEMINI_API_KEY=$env:GEMINI_API_KEY" capaclips
Remove-Item Env:GEMINI_API_KEY
```

La clave de Gemini debe tratarse como secreta y nunca agregarse al frontend, al repositorio ni a una variable `VITE_*`.
