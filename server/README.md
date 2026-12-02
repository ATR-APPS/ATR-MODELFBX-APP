# ATR-MODELFBX Local Photo-to-3D Server

Motor local 100% gratuito y sin APIs de pago basado en **Tencent Hunyuan3D-2mv** (`hunyuan3d-dit-v2-mv-turbo`) + texturizado multi-vista sin compilación C++.

## Requisitos
- Windows con GPU NVIDIA (8–12 GB VRAM recomendados, ej. RTX 3060 12 GB).
- Python 3.10 – 3.12 y `git`.

## Instalación (solo una vez)

```powershell
cd server
.\setup.ps1
```

## Iniciar el servidor

```powershell
cd server
.\start.ps1
```

El servidor escuchará en `http://127.0.0.1:8000`.
La primera vez que generes un modelo descargará automáticamente los pesos de HuggingFace (~4–6 GB) y los guardará en caché local.

Para usar otro puerto: `.\start.ps1 -Port 8010`.

## Encenderlo desde la web

Con la app en local (`npm run dev`) no hay que configurar nada: pulsa **Encender** en **Desde fotos (IA)**.
Si la carpeta es otra, cámbiala en la pestaña **Servidor**.

### Desde la versión publicada (opcional)

En **Desde fotos (IA) → Servidor**, escribe la ruta de esta carpeta, copia el comando de activación y ejecútalo una vez en PowerShell.
Registra el enlace `atr-photo3d://` para tu usuario de Windows y, a partir de ahí, el botón **Encender** abre el servidor en el puerto elegido.
Para apagarlo, pulsa **Apagar** en la web o cierra su ventana. Si mueves la carpeta, repite la activación. Para quitarlo:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\launcher.ps1 -Uninstall
```

## Uso desde ATR-MODELFBX
1. Abre la aplicación web (`npm run dev` o la versión en GitHub Pages).
2. Haz clic en **Desde fotos (IA)** en la barra superior.
3. Sube de 1 a 4 fotos (Frente obligatorio; Atrás, Izquierda, Derecha opcionales).
4. Haz clic en **Generar modelo 3D**. El `.glb` generado se cargará directo en el visor para optimizarlo o exportarlo a **FBX**, **OBJ**, **GLB** o **Blockbench**.
