# si algo falla

Empieza por el mensaje en pantalla: Orquel dice qué ha pasado y qué puedes hacer. Estos son los casos más comunes.

## Modelos
- **«Demasiadas peticiones»:** el proveedor te está limitando. La cola espera y vuelve a intentarlo. Si es un modelo gratis, prueba otro.
- **La clave funciona pero no hay respuesta:** Anthropic y OpenAI necesitan saldo en la cuenta de API.
- **Tu plan no aparece:** repite su comando de inicio de sesión en una terminal nueva y reinicia Orquel. Los comandos están en [conectar proveedores](/docs/providers).
- **El modelo no puede ver un enlace o tu carpeta:** comprueba que **● navegador** está encendido y que el chat tiene un proyecto. Algunos modelos solo conversan.

## La app
- **«La última sesión no se cerró bien»:** tus datos ya se comprobaron. Elige **seguir**.
- **La base de datos está dañada:** elige **restaurar copia**. El archivo dañado se conserva.
- **Datos bloqueados:** Orquel no puede leer su clave, porque falta `secrets.json` o usas otro usuario de Windows. No se cambia nada.
- **La ventana está fuera de la pantalla:** cierra la app y borra `window-state.json` en `%APPDATA%\orquel`.
- **No arranca después de cambiar sus archivos:** instálala otra vez. Tus datos se quedan.

## Windows
- **No llegan notificaciones:** revisa **ajustes › notificaciones** y que Windows no esté en No molestar.
- **Windows Hello no aparece:** configura un PIN, tu cara o tu huella en las opciones de inicio de sesión de Windows.
- **Se rechazó una actualización:** no estaba firmada por Orquel, así que no se instaló nada. Avísanos, por favor.

## Si sigues igual
[Avisa del problema en GitHub](https://github.com/swogvex/orquel/issues) con tu versión, que está en **ajustes › acerca de**. Si es un problema de seguridad, escribe en privado como se explica en [seguridad](/security).
