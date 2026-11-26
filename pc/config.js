// =============================================================
//  CONFIGURACIÓN DE ALABANZAS MMM  (PC de la iglesia)
//  Ábrelo con el Bloc de notas. Después de cambiarlo, cierra la
//  ventana negra y vuelve a abrir INICIAR.bat
// =============================================================

// 1) Datos de Firebase (proyecto antioquia-9b5a7) — YA ESTÁN PUESTOS, no tocar
const firebaseConfig = {
  apiKey: "AIzaSyBBadBw9ISyXhrArD9D5Kua1AZtKvHgT4c",
  authDomain: "antioquia-9b5a7.firebaseapp.com",
  projectId: "antioquia-9b5a7",
  storageBucket: "antioquia-9b5a7.firebasestorage.app",
  messagingSenderId: "215703881297",
  appId: "1:215703881297:web:519a2c37bbc41d9e1ada70"
};

// 2) Dirección de la app de los hermanos en GitHub Pages (ver LEEME.txt, Parte 2)
//    Ejemplo: "https://rito3d.github.io/alabanzas/"
const DIRECCION_WEB = "";

// 3) Claves para usar la app dentro de la iglesia (WiFi):
const CLAVE_HERMANOS = "alabanzas";   // para los hermanos y músicos
const CLAVE_CONTROL  = "control";     // solo para quien maneja la pantalla LED

// Nombre que aparece en la app
const NOMBRE_GRUPO = "Alabanzas MMM";

// Código secreto del grupo en la nube. Déjalo vacío: se crea solo la primera vez
// y se guarda en datos/codigo-grupo.txt. Si instalas la app en OTRA PC, copia aquí
// ese mismo código para que use las mismas alabanzas.
const CODIGO_GRUPO = "";
