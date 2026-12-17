# Guía: conectar la base de datos (Supabase) y publicar en Vercel

Tiempo aproximado: 30 a 45 minutos. Necesita cuentas gratuitas en [Supabase](https://supabase.com), [GitHub](https://github.com) y [Vercel](https://vercel.com).

---
## Parte A · Supabase (PostgreSQL)

### 1. Crear el proyecto
1. Entre a Supabase → **New project**.
2. Nombre: `ferreteria-el-cabo`. Región: la más cercana (por ejemplo *East US*).
3. Escriba una **Database Password** larga y guárdela en un gestor de contraseñas. **No** la ponga en el código.
4. Espere a que termine de crearse (1–2 minutos).

### 2. Crear las tablas, funciones y seguridad
1. En el menú izquierdo: **SQL Editor → New query**.
2. Abra el archivo `supabase/schema_completo.sql`, copie **todo** su contenido y péguelo.
3. Pulse **Run**. Debe terminar con *Success*. (Si falla a la mitad, copie el mensaje de error y no vuelva a ejecutar a ciegas; el script es re-ejecutable, así que correrlo de nuevo es seguro.)
4. Verifique en **Table Editor** que aparecen las tablas `products`, `sales`, `purchases`, `supplier_product_codes`, etc.

> Si más adelante recibe cambios de esquema, vendrán como archivos nuevos en `supabase/migrations/` (con fecha). Se ejecutan en el SQL Editor, en orden.

### 3. Copiar las llaves del proyecto
1. **Project Settings → API**.
2. Copie:
   - **Project URL** → será `VITE_SUPABASE_URL`
   - **anon public key** → será `VITE_SUPABASE_ANON_KEY`
3. **Nunca** use la llave `service_role` en la aplicación web: da acceso total y saltaría la seguridad (RLS).

### 4. Configurar la autenticación
1. **Authentication → URL Configuration**:
   - *Site URL*: la dirección de Vercel (la tendrá en la Parte B; vuelva aquí al terminar).
   - *Redirect URLs*: agregue la misma dirección y `http://localhost:5173`.
2. **Authentication → Providers → Email**: deje activo *Email*. Para uso interno de un solo negocio puede desactivar *Confirm email* si no quiere depender del correo.
3. **Crear al administrador**: abra la aplicación, pestaña *Crear cuenta*, y registre su correo. **El primer usuario queda como Administrador activo automáticamente.**
4. **Cerrar el registro público**: *Authentication → Providers → Email → desactive «Allow new users to sign up»*. El resto del personal se crea desde la pantalla **Gestión de Usuarios** de la aplicación.

### 5. Respaldos
*Project Settings → Database → Backups*. El plan gratuito no incluye respaldos diarios descargables; haga un respaldo manual periódico con *Database → Backups* o con `pg_dump` desde su computadora.

---
## Parte B · Vercel

### 1. Subir el código a GitHub
1. Cree un repositorio privado en GitHub (o use el que ya tiene: `perryman09/ferreteria-el-cabo`).
2. Suba el proyecto **sin** `node_modules`, `dist` ni archivos `.env`:
   ```bash
   git add .
   git commit -m "Versión para producción"
   git push origin main
   ```
3. Confirme que existe un `.gitignore` con al menos:
   ```
   node_modules
   dist
   .env
   .env.*
   ```

### 2. Archivo `vercel.json` (obligatorio para esta app)
La aplicación usa rutas como `/pos` o `/products`. Sin esta regla, al recargar la página Vercel responde 404. Cree en la **raíz del proyecto** (junto a `package.json`) el archivo `vercel.json`:
```json
{
  "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }]
}
```

### 3. Importar el proyecto en Vercel
1. Vercel → **Add New → Project** → elija el repositorio de GitHub.
2. Configuración (Vercel la detecta sola):
   - **Framework Preset**: Vite
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
3. En **Environment Variables** agregue (para *Production*, *Preview* y *Development*):

   | Nombre | Valor |
   |---|---|
   | `VITE_SUPABASE_URL` | el *Project URL* de Supabase |
   | `VITE_SUPABASE_ANON_KEY` | la *anon public key* de Supabase |

4. Pulse **Deploy**. Al terminar tendrá una dirección como `https://ferreteria-el-cabo.vercel.app`.

### 4. Cerrar el círculo
1. Vuelva a Supabase → *Authentication → URL Configuration* y ponga esa dirección como **Site URL** y en **Redirect URLs**.
2. Abra la dirección de Vercel, registre al administrador (si no lo hizo) y pruebe: abrir caja, vender, imprimir ticket.
3. **Dominio propio** (opcional): Vercel → *Settings → Domains*.

### 5. Actualizaciones
Cada `git push` a `main` publica automáticamente una versión nueva. Si falla el *build*, Vercel mantiene la versión anterior funcionando.

---
## Comprobaciones y problemas frecuentes

| Síntoma | Causa probable | Solución |
|---|---|---|
| Pantalla de login dice «Conexión a Supabase pendiente» | Faltan las variables `VITE_...` | Agréguelas en Vercel y haga *Redeploy* (las variables se leen al construir). |
| Al recargar `/pos` sale 404 | Falta `vercel.json` | Créelo como en el paso B2. |
| «Correo o contraseña incorrectos» con datos correctos | Usuario inactivo o correo sin confirmar | Un administrador debe activarlo en *Gestión de Usuarios*; o confirme el correo. |
| Error de permisos (`42501`) al guardar | El rol no tiene el permiso | Revise la matriz *Roles y Permisos* en Configuración. |
| El botón «Entrar en modo local» no aparece | Es intencional: con Supabase configurado, en producción solo se permite entrar con cuenta | — |
| Las importaciones de compras no recuerdan nombres del proveedor | No se ejecutó la migración `20261217` | Ya viene incluida en `schema_completo.sql`; si usó el esquema viejo, ejecútela. |

## Checklist de seguridad antes de abrir el negocio
- [ ] Contraseña de la base guardada en un gestor, no en el código.
- [ ] Solo la `anon key` en Vercel (nunca la `service_role`).
- [ ] Registro público de usuarios desactivado.
- [ ] El administrador usa contraseña larga y única.
- [ ] Respaldo manual hecho al menos una vez.
- [ ] Probada una venta completa con ticket impreso y un cierre de caja.
