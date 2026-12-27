# Compilación personal y barra lateral

## Conserva el orden

- Preserva el orden manual compartido por el servidor, los grupos y subgrupos, las posiciones de proyectos y las de hilos activos y fijados. Al sincronizar, respeta el último movimiento realizado desde cualquier equipo. Para cambios de orden comprueba que tanto la agrupación de eventos como el registro de cambios usen `shellChangeKey` para representar `project.sidebar-ordered` con la clave compartida `project:sidebar-order`.
- En la lista agrupada no agregues filas en blanco sobre la lista, líneas ni sangrías escalonadas.
- Antes de una compilación personal o una migración, comprueba que haya un respaldo privado verificado del orden actual. Usa el valor de `T3_DIR` indicado en la guía de Automatizaciones. Conserva los respaldos en `$T3_DIR/.local/state/t3code-build/order-backups/`. Consulta SQLite solo en una transacción de lectura y LevelDB heredado desde una copia temporal. No restaures automáticamente ni des por buena una diferencia sin resolver.
- Reproduce la estructura con datos ficticios y nombres neutros, incluidos grupos que solo tengan subgrupos. No publiques nombres reales, capturas privadas ni respaldos. Comprueba el orden antes y después de instalar y al abrirse la nueva versión, sin provocar el arranque.

## Escribe el mod para que no choque

El original se integra dos veces al día y choca donde el mod edita, renombra, mueve o reindenta sus líneas.

- Deja la lógica en archivos propios y engánchala con la inserción más corta: una llamada, un retorno temprano o una propiedad. No toques las líneas del original ni agregues nombres a sus listas de `import`.
- El original deja de chocar también en lo que el mod reemplaza, y ahí sus mejoras no llegan solas. Antes de cambiar las carpetas, compara `SidebarFolderList.tsx` y `useSidebarFolders.ts` con lo que `Sidebar.tsx` hace sin ellas.
- Pon las pruebas del mod en archivos propios y sus textos en `apps/web/src/i18n/mod/`. El aporte del mod al contexto de los agentes va en `apps/server/src/provider/agentContextBudgetMod.json`.
- Si envuelves una función del original, pásale todos los argumentos: `(...args) => original(...args)`. Con una lista fija, un argumento que el original agregue se pierde sin conflicto de fusión.
- Si agregas, mueves o renombras una prueba, corrige `.github/mod-tests.txt`, la lista del CI del fork (`mod.yml`). La compilación personal corre esa misma lista y se detiene si falta una ruta.

## Coordina la integración con Automatizaciones

1. Para un conflicto que te llega con su ID sigue `101-T3-Automatizaciones/t3code-build/CONFLICT-PROMPT.md`. Para lo demás, `AUTO-FIX-PROMPT.md` y, para una fusión manual, `BUILD-AFTER-MANUAL-MERGE.md` de esa carpeta. Respeta fusiones pendientes y trabajo concurrente. No borres el bloqueo ni repitas un intento resuelto.
2. Mantén los cambios propios en ramas de trabajo para `shared-sidebar-order`. Deja intactos `boring-manual-order` y el PR original de orden manual (#42216). El actualizador integra primero `upstream/main` y después el mod en `$T3_DIR/.worktrees/t3code/local-build`. Ese árbol es de integración. No guardes cambios personales allí.
3. En un conflicto encargado a Mods, resuelve y prueba bajo el bloqueo de la guía. Entrega a Automatizaciones el identificador de incidente, ambos padres, la huella del árbol preparado, los cambios y las pruebas. Deja la fusión preparada sin commit. Automatizaciones dirige la revisión integrada, instalación, respaldo, distribución, comprobación y aviso. El actualizador publica el commit instalado de `local-build` y reintenta su envío. Nunca subas esa rama a mano ni la fuerces.

## Instala enseguida lo que pidió el usuario

- Si él pidió el cambio y ya está aprobado y subido, lanza la compilación sin esperar la de las 05:00 o las 17:00. El actualizador toma la rama local `shared-sidebar-order`, no la de `origin`: comprueba que contiene tu commit. Lo que él no espera entra con la automática.
- Mira antes `python3 t3code-build/incident.py status` en `101-T3-Automatizaciones`. Con una fusión pendiente o un incidente que no sea `sync` ni `push`, no la lances: avisa a Automatizaciones y dile al usuario qué falta. Con una compilación en curso o el bloqueo ocupado, espera a que termine.
- Lánzala en segundo plano con `systemctl --user start t3code-build.service`. Suele tardar entre 5 y 13 minutos y puede terminar bien sin instalar nada. Antes de pedirle que reinicie T3, comprueba con el mismo `status` que el `merge` instalado contiene tu commit y que `order` no está en `pending`. Si falta el commit, repite estos pasos una vez. Si `order` sigue en `pending`, no le pidas reiniciar y avisa a Automatizaciones.
