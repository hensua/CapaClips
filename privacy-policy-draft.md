# Política de privacidad de CapaClips

> **BORRADOR PARA REVISIÓN — no publicar todavía.** Completa los campos entre corchetes y confirma las prácticas de retención, contacto y jurisdicción antes de usar este texto en Google Auth Platform.

**Última revisión del borrador:** [fecha]  
**Responsable del servicio:** [nombre legal o persona responsable]  
**Contacto de privacidad:** [correo de contacto]

## 1. Alcance

Esta política describe cómo CapaClips procesa información cuando utilizas la aplicación web para iniciar sesión, preparar y editar clips, guardar proyectos o conectar tu canal de YouTube.

## 2. Información que procesamos

- **Cuenta:** Firebase Authentication recibe los datos básicos de la cuenta de Google que eliges para iniciar sesión, como identificador de usuario, correo electrónico, nombre y, si está disponible, foto de perfil.
- **Preferencias e historial:** la aplicación puede guardar tus preferencias, URL de origen, títulos, duración, subtítulos, ajustes de encuadre, marcas de agua y datos sobre clips y publicaciones.
- **Canal de YouTube:** al conectarlo, CapaClips consulta el identificador, nombre, URL personalizada e imagen del canal. Si solicitas publicar un clip, procesa el video y los metadatos que indiques, como título, descripción, etiquetas y privacidad de la publicación.
- **Contenido para editar:** se procesan las URL de origen y los archivos de video o audio necesarios para extraer, convertir, editar, subtitular y descargar clips. Si introduces cookies de YouTube para acceder a una fuente, se envían al servidor de procesamiento y se usan durante ese trabajo.
- **Funciones de IA:** cuando solicitas análisis de encuadre, transcripción u optimización de texto, se pueden enviar a Google Gemini fotogramas, fragmentos de audio y/o el texto del clip necesario para completar esa función.
- **Marcas de agua:** las imágenes y ajustes de las marcas de agua que guardas pueden almacenarse en el navegador y asociarse a tu perfil.

## 3. Dónde se guarda la información

- La aplicación guarda borradores, preferencias y metadatos en el almacenamiento local del navegador (`localStorage`). Los archivos de video y audio pueden guardarse en el almacenamiento del navegador (`IndexedDB`) para poder recuperarlos o editarlos en ese dispositivo.
- Si inicias sesión, CapaClips sincroniza ciertos datos de perfil, preferencias, clips y marcas de agua con Firebase Firestore bajo tu cuenta.
- Los archivos necesarios para procesar o servir clips se guardan en la caché del servidor. En la versión actual no hay un plazo automático fijo para eliminar los clips válidos: se pueden borrar desde la aplicación y también pueden dejar de estar disponibles cuando la instancia de alojamiento se reinicia o se reemplaza.
- **Acceso a archivos:** actualmente, las rutas de reproducción de archivos del servidor no requieren una sesión de Firebase. Cualquier persona que obtenga la URL exacta de un clip podría acceder a él mientras el archivo siga disponible. No compartas esas URL si el contenido es privado.

Cerrar sesión no necesariamente elimina los datos que ya están guardados en el navegador o en Firestore.

## 4. Uso de datos de Google y YouTube

CapaClips solicita permisos de YouTube para consultar los datos básicos del canal conectado y subir videos únicamente cuando inicias esa acción. El token de acceso de YouTube se conserva en memoria durante la sesión de la aplicación y se envía al servidor para realizar la subida; la aplicación no lo guarda deliberadamente en `localStorage` ni en `sessionStorage`.

Los videos y metadatos que publiques se transfieren a YouTube y quedan sujetos a la configuración de privacidad que selecciones y a las políticas de Google/YouTube. El uso y la transferencia de datos obtenidos mediante API de Google deben cumplir la [Política de datos de usuario de los servicios de API de Google](https://developers.google.com/terms/api-services-user-data-policy), incluidos sus requisitos de uso limitado.

## 5. Proveedores externos

Para prestar el servicio, CapaClips utiliza Firebase Authentication y Firestore, servicios de alojamiento y procesamiento en la nube, Google Gemini para las funciones de IA que solicites y YouTube Data API para consultar el canal o publicar videos. Al procesar una fuente, el servidor también puede comunicarse con el servicio que aloja dicha fuente.

Cada proveedor procesa los datos conforme a sus propios términos y políticas. [Confirma aquí las regiones de alojamiento y los proveedores efectivamente utilizados antes de publicar.]

## 6. Conservación y eliminación

Los datos locales permanecen en el navegador hasta que uses las funciones disponibles para borrar clips o borradores, o elimines los datos del sitio en el navegador. Los metadatos sincronizados permanecen en Firebase mientras sean necesarios para prestar el servicio y hasta que se eliminen tras una solicitud. Al borrar un clip, la aplicación solicita eliminar sus archivos de la caché del servidor; no hay un plazo de expiración automático fijo y la eliminación debe confirmarse en la implementación antes de prometer un plazo concreto.

Para solicitar acceso, corrección o eliminación de los datos asociados a tu cuenta, contacta a **[correo de contacto]**. También puedes desconectar YouTube desde CapaClips o revocar el acceso desde la configuración de seguridad de tu cuenta de Google. La revocación del permiso no elimina por sí sola el contenido que ya hayas publicado en YouTube.

## 7. Seguridad

CapaClips utiliza Firebase Authentication para identificar sesiones y limita el acceso a los datos sincronizados de acuerdo con la configuración de Firebase. Los tokens de acceso de YouTube no se guardan deliberadamente de forma persistente. Ningún método de transmisión o almacenamiento puede garantizar seguridad absoluta.

## 8. Contenido de terceros

Debes contar con los derechos y permisos necesarios para procesar y publicar los videos, audios, imágenes y demás contenido que proporciones. CapaClips no adquiere la propiedad de ese contenido por procesarlo.

## 9. Cambios y contacto

Esta política podrá actualizarse cuando cambien el servicio o sus prácticas. La versión vigente indicará su fecha de entrada en vigor. Para preguntas o solicitudes de privacidad, escribe a **[correo de contacto]**.

---

## Pendiente antes de publicar

- Sustituir el nombre del responsable, correo de privacidad y fechas.
- Confirmar la jurisdicción aplicable y cualquier aviso legal requerido.
- Revisar la retención real y los controles de eliminación de Firebase y del alojamiento.
- Resolver si las URL de clips deben exigir autenticación antes de permitir que el servicio se use públicamente.
- Confirmar proveedores y regiones de procesamiento.
