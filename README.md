# Calculagrox

> Todo tu negocio del agro en un solo lugar. El nombre visible y el dominio canónico son Calculagrox (`https://calculagrox.vercel.app`). El repo GitHub, el proyecto de Vercel (`campagrox`) y el schema de Postgres `agrojc` conservan el nombre técnico anterior; `campagrox.vercel.app` y `agrojc.vercel.app` redirigen 308 al dominio nuevo.

Plataforma agro todo-en-uno: **precios de granos en tiempo real**, **calculadoras agronómicas**, **gestión comercial / facturación** (CRM-ERP liviano estilo Finnegans, con cuentas corrientes Blanco / Gestión / Marmolada, en pesos y dólares) y **marketplace** de agroquímicos, insumos, maquinaria, campos y estancias. Pensada mobile-first para gente del campo y preparada para escalar de Argentina a Brasil y el resto de LatAm.

**Stack:** Next.js 15 (App Router, RSC, Server Actions) · Tailwind v4 + componentes estilo shadcn/ui · Supabase (Auth, Postgres + RLS, Storage) · Vercel (ISR + Cron) · Vitest.

---

## Módulos

| Módulo | Rutas | Estado |
|---|---|---|
| Precios | `/precios`, `/precios/[grano]` | Datos en vivo: pizarra BCR Rosario, CBOT/CME (vía Yahoo), CEPEA Brasil, dólar mayorista y BRL. ISR 15 min + snapshots diarios |
| Calculadoras | `/calculadoras`, `/calculadoras/[slug]` | 8 calculadoras: margen bruto, densidad de siembra, merma por humedad, costo/ha, NPK, pulverización, precio en chacra, conversor qq/t/saca/bushel |
| CRM / Facturación | `/app/*` | Clientes, proveedores, cuenta corriente, remito → factura, facturas de compra, recibos, órdenes de pago, cheques en cartera, canje, diferencia de cambio. Importar cuenta existente (Gestión). Numeración manual del comprobante (si se deja vacío, se asigna el siguiente). Autocompletado por CUIT |
| ARCA | `src/lib/crm/arca.ts` | Payload `FECAESolicitar` completo y testeado; transporte SOAP/WSAA enchufable (ver pendientes) |
| Marketplace | `/marketplace/*`, `/app/publicaciones` | Catálogo SEO, búsqueda, consultas, pedidos con comisión, verificación de vendedores, destacados pagos, fotos en Storage |
| Monetización | `/planes`, `/app/plan` | Freemium con límites **en la base de datos**, planes Basic/Pro/Enterprise, comisión 3–8 %, destacados, Mercado Pago (suscripción + checkout) |
| SEO | `sitemap.xml`, `robots.txt`, JSON-LD | Metadatos + canonical, Breadcrumb/FAQ/Product/Article/SoftwareApplication schema, blog técnico |
| White-label | `/partners`, env `NEXT_PUBLIC_BRAND_*` | Un deploy por partner con su dominio, nombre y color; tabla `partners` para revenue share |

## Arquitectura

```
src/
  app/
    (public)/          Páginas públicas SEO (ISR): home, precios, calculadoras, marketplace, blog, planes
    app/(org)/         App privada (requiere sesión + organización): dashboard, CRM, cheques, canjes, plan
    app/onboarding     Alta de empresa (RPC create_organization)
    api/cron/prices    Snapshot diario de precios (Vercel Cron)
    api/webhooks/      Mercado Pago (firma HMAC verificada, re-consulta la API)
  lib/
    regions.ts         Config por país (moneda, CUIT/CNPJ, autoridad de facturación, IVA, unidad)
    units.ts           Conversiones kg/qq/t/saca/bushel por grano
    calculators/       Fórmulas puras + registro declarativo (UI y SEO salen del mismo registro)
    prices/            Fuentes (parsers con fixtures reales) + agregador tolerante a fallas
    crm/               Dominio puro (totales, letras, saldo, dif. de cambio, canje), ARCA, acciones y queries
    billing/           Planes, Mercado Pago, acciones de checkout
    marketplace/       Categorías, queries y acciones
  content/blog.ts      Posts tipados (sin dependencia MDX)
supabase/
  migrations/          Esquema multi-tenant con RLS, triggers de límites, RPC transaccional, grants por columna, storage
  seed.sql             Planes y categorías
```

**Decisiones clave**

- **Multi-tenant por `org_id` + RLS** en todas las tablas de negocio. Funciones `is_member()` / `has_role()` (owner/admin/member/viewer).
- **Límites freemium en triggers de Postgres** (`PLAN_LIMIT: …`), no en el frontend → no se pueden saltear vía API. `plan_id`, `partner_id` y `featured_until` solo los cambia el service role (grants por columna).
- **Una sola tabla `documents`** para todos los comprobantes → la cuenta corriente es una vista (`account_movements`) en moneda base, y `open_items` calcula pendientes por comprobante en su moneda.
- **`create_document` RPC** graba comprobante + renglones + medios de pago + cheques + imputaciones + ND/NC de diferencia de cambio **en una sola transacción**.
- **Precios honestos:** cada fuente puede fallar sin romper la página; se muestra qué fuente falló, se marca "Estimado" cuando la BCR publica S/C (E), y "Último guardado" cuando se usa el snapshot. Nunca se inventan precios.
- **Regionalización:** todo lo específico de país vive en `regions.ts` (moneda, IVA, identificador fiscal, proveedor de e-invoicing). Brasil/Uruguay/Paraguay ya tienen config; falta su adaptador fiscal.
- **UX de campo:** botones e inputs de 48 px, barra inferior en el celular, resultados de calculadoras en vivo, accesos rápidos (Facturar / Cobrar / Compras / Pagar).

## Correr localmente

```bash
npm install
cp .env.example .env.local   # opcional: sin Supabase funcionan precios, calculadoras y blog
npm run dev
```

Con Supabase:

```bash
supabase link --project-ref <ref>
supabase db push            # aplica supabase/migrations
psql "$DATABASE_URL" -f supabase/seed.sql
```

Scripts: `npm test` (Vitest, 83 tests), `npm run typecheck`, `npm run lint`, `npm run build`.

## Deploy (Vercel)

1. Importar el repo en Vercel y cargar las variables de `.env.example`.
2. `vercel.json` programa `/api/cron/prices` días hábiles 20:30 UTC (definir `CRON_SECRET`).
3. Webhook de Mercado Pago → `https://<dominio>/api/webhooks/mercadopago` con `MERCADOPAGO_WEBHOOK_SECRET`.

## Pendientes / próximos pasos

- **ARCA WSFE en producción:** implementar `EInvoicingProvider` con WSAA (certificado en Supabase Vault) o un proveedor (p. ej. AfipSDK). La construcción del request ya está testeada.
- **Brasil:** adaptador NF-e (SEFAZ), precios en sacas por defecto, traducción pt-BR.
- **Fotos del marketplace:** pasar a *signed upload URLs* para superar el límite de 4,5 MB por request de Vercel.
- **Panel de administración** para aprobar verificaciones de vendedores (hoy se hace en Supabase).
- **Pagos dentro del marketplace** (split de Mercado Pago) para cobrar la comisión automáticamente; hoy se registra en el pedido.
- **Canje → comprobante:** generar la NC/liquidación al registrar entregas de granos.
- **Fuentes de precios con licencia** (Matba-Rofex, CME DataMine) para uso comercial a escala; las actuales son públicas.
- Alertas de precios (tabla `price_alerts` ya creada), tests E2E (Playwright).

## Importar cuenta existente (Gestión)

En **Clientes → Nuevo → Importar cuenta existente** o en la ficha del cliente. Solo escribe en el ledger Gestión (Facturas X y recibos). El Excel típico por cliente tiene un bloque de productos (`CANTIDAD`, `PRODUCTO`, `PRECIO`, `TOTAL`, `FECHA`, `ENTREGAS`) y otro de pagos (`FECHA`, `MONTO`, `TC`, `USD`, `BENEFICIARIO`), a veces lado a lado, más un saldo **DEBE**. La columna **PROVEEDOR** se omite siempre: no se guarda ni se muestra. Después de leer el archivo hay una pantalla de revisión (editable) y una conciliación entre el saldo calculado y el DEBE de la planilla. La nota del caso queda en el lote (`import_batches`) y se copia a cada comprobante.

Formatos: Excel/CSV (siempre), PDF de texto, fotos PNG/JPG o PDF escaneado con OCR. Sin OCR configurado, las fotos muestran “OCR no configurado” y se pueden cargar las filas a mano.

### OCR (opcional)

Variables: `OCR_PROVIDER=google_document_ai` o `google_vision`, `GOOGLE_CLOUD_PROJECT`, `DOCUMENT_AI_LOCATION`, `DOCUMENT_AI_PROCESSOR_ID`, `GOOGLE_APPLICATION_CREDENTIALS_JSON` o `GOOGLE_VISION_API_KEY`. Los originales de imports no se guardan. Las fotos/PDF de **facturas de compra** sí: bucket privado `campagrox-docs` (carpeta por org, RLS por miembro) y, si hay OCR, se precargan número del emisor, fecha y total.

### Mejoras de la junta (diciembre 2026)

- **Medios de pago unificados**: Contado, Efectivo, Cheque 30/60/90 (fecha de pago = emisión + N días), Canje (con observaciones, opcionalmente vinculado a un canje de `/app/canjes`), Tarjeta/Nera, más Retención (IIBB/Ganancias/Percepción/IVA/SUSS con número). Los valores viejos (`transferencia`, `cheque`, etc.) siguen válidos.
- **Tipo de pago** en el comprobante, junto al punto de venta.
- **Compras**: sin punto de venta; “Número de factura del emisor” libre (se interpreta `0003-00001234` para los libros); foto con cámara (`capture=environment`) o archivo.
- **Lote y vencimiento** por renglón.
- **NC/ND**: selector de facturas pendientes del cliente; ND exige motivo (Cheque rechazado / Diferencia de cambio / Gastos administrativos / Otros con detalle).
- **Cuentas bancarias** (Configuración) como origen/destino de cada medio de pago.
- **Dólar oficial BCRA** en el inicio con botón Actualizar.
- **Libro IVA Digital ARCA** (RG 4597): TXT de comprobantes y alícuotas de ventas y compras en `/app/libros` (ver aproximaciones en la página).
- **Portal de invitados** (`/portal`): el admin invita por email desde la ficha del cliente/proveedor. El invitado ve solo la Gestión y la Marmolada de esa parte (con fecha y hora de carga) y, si el admin lo habilita, puede editar observaciones. RLS: `party_guests`, `is_party_guest()`.
  - Emails con [Resend](https://resend.com) cuando existe `RESEND_API_KEY`: la invitación se manda por mail con el link de ingreso (el admin igual puede copiar el link) y cada movimiento nuevo de Gestión avisa por mail a los invitados activos que tengan los avisos activados ("Pausar avisos" en la ficha). Remitente: `RESEND_FROM_EMAIL`, si no `NOTIFY_FROM_EMAIL` (nombre anterior), si no `Calculagrox <onboarding@resend.dev>`. Sin dominio verificado en Resend, solo llegan al mail de la cuenta de Resend. Sin `RESEND_API_KEY`, la app genera un link de ingreso para compartir por WhatsApp y registra `no_provider` en `guest_notifications`. Los errores de Resend se registran en los logs y en `guest_notifications` (`failed`) sin cortar la carga del movimiento.
  - En Supabase Auth → URL Configuration (Authentication → URL Configuration): Site URL `https://calculagrox.vercel.app`. En Redirect URLs agregá `https://calculagrox.vercel.app/**` y dejá también `https://campagrox.vercel.app/**` y `https://agrojc.vercel.app/**`.

### Numeración de comprobantes

Por ahora es **manual**: el número que cargás se respeta (ventas, Gestión, compras e importaciones). Si lo dejás vacío, el trigger `assign_document_number` asigna el siguiente de la serie. Cuando estén configurados los puntos de venta se puede volver a sugerir el correlativo por defecto.

### Autocompletado por CUIT

En el alta de cliente, CUIT + **Buscar**. Se valida el dígito verificador y se intenta completar razón social, tipo de sociedad, provincia, localidad y actividad principal. Contactos de administración y compras quedan manuales salvo que la fuente los traiga. Todos los campos siguen editables.

Fuentes (en este orden; si una falla o no trae un campo, se consulta la siguiente y se unen resultados parciales). Timeout de ~5 s por fuente. Si todas fallan, el formulario muestra: *No se pudo consultar el CUIT en este momento. Completá los datos a mano.* Nunca se muestra el error crudo del proveedor.

- **Indicadores.ar** (`GET /v1/empresa?cuit=`, header `api-key`): primario. Requiere `INDICADORES_API_KEY`. 1 crédito por ficha. Un CUIT de persona responde la ficha de persona (`nombre_completo`, `fiscal.condicion`, `fiscal.iva`, `fiscal.domicilio` como texto "CALLE, LOCALIDAD, PROVINCIA"). Trae razón social/nombre, forma legal, provincia, localidad, actividad y condición IVA.
- **Cuitalizer** (`POST /api/v1/contribuyente/consultar`): segundo. Requiere `CUITALIZER_API_KEY`. Se consulta solo si a Indicadores le faltan datos núcleo o la condición IVA. 1 crédito por consulta.
- **ConsultaCUIT** (padrón AFIP/ARCA publicado, sin clave): último fallback. Completa nombre/razón social, tipo de persona y condición IVA. **No informa provincia, localidad ni actividad.**
- Los CUIT que empiezan con 20, 23, 24 o 27 se cargan como *Persona física*.
- El padrón oficial de ARCA por SOAP (`ARCA_CERT` / `ARCA_KEY`) sigue preparado pero el transporte WSAA todavía no está conectado. TangoFactura dejó de estar soportado y ya no se consulta.

