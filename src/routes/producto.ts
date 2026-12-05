import { Hono } from 'hono'
import { pool } from '../db'
import { sucursal as SucursalTable, producto as ProductoTable, categoria as CategoriaTable, productoIngrediente as ProductoIngredienteTable, ingrediente as IngredienteTable, itemPedido as ItemPedidoTable, itemPedidoUnificado as ItemPedidoUnificadoTable, itemPedidoDelivery as ItemPedidoDeliveryTable, itemPedidoTakeaway as ItemPedidoTakeawayTable, etiqueta as EtiquetaTable, productoPuntos as ProductoPuntosTable, productoAgregado as ProductoAgregadoTable, agregado as AgregadoTable, varianteProducto as VarianteProductoTable } from '../db/schema'
import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2'
import { authMiddleware } from '../middleware/auth'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { eq, and, inArray, like, notInArray, isNull, sql, gte } from 'drizzle-orm'
import { S3Client, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import UUID = require("uuid-js");
import { errorImagenDataUrl, leerImagenesExtra, MAX_IMAGENES_EXTRA, resolverImagenesProducto } from '../lib/producto-imagenes'
import { descargarImagenRemota, ImagenRemotaInvalida } from '../lib/imagenes-remotas'
import { esImagenProductoPropia, guardarImagenProductoImportada } from '../lib/producto-imagenes-r2'
import { quitarProductosEjemplo } from '../lib/productos-ejemplo-db'
import { productoCanjeable } from '../lib/puntos-variantes'
import { gruposVariantesExtra, normalizarGruposEntrada } from '../lib/variantes-extra'


const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID;
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID;
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY;
const R2_BUCKET_NAME = process.env.R2_BUCKET_NAME;
const R2_PUBLIC_URL = process.env.R2_PUBLIC_URL?.replace(/\/$/, '');

if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME || !R2_PUBLIC_URL) {
  console.error("FATAL ERROR: Faltan variables de entorno de Cloudflare R2. La aplicación no puede manejar imágenes.");
  process.exit(1);
}

const s3Client = new S3Client({
  region: "auto",
  endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
  },
});

async function saveImage(base64String: string): Promise<string> {
  const match = base64String.match(/^data:(image\/\w+);base64,/);
  if (!match) {
    throw new Error('Formato de base64 inválido para saveImage');
  }
  const mimeType = match[1];
  const fileExtension = mimeType.split('/')[1] || 'png'; // Extrae extensión

  const base64Data = base64String.replace(/^data:image\/\w+;base64,/, "");
  const buffer = Buffer.from(base64Data, "base64");

  const uuid = UUID.create().toString();
  const fileName = `${uuid}.${fileExtension}`; // Nombre del objeto en R2

  const command = new PutObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: fileName,
    Body: buffer,
    ContentType: mimeType,
  });

  try {
    await s3Client.send(command);
    const publicUrl = `${R2_PUBLIC_URL}/${fileName}`; // Construye la URL pública completa
    console.log(`Imagen guardada en R2: ${publicUrl}`);
    return publicUrl;
  } catch (error) {
    console.error(`Error al subir ${fileName} a R2:`, error);
    throw new Error("Error al guardar la imagen en el almacenamiento en la nube.");
  }
}

async function deleteImage(imageUrl: string): Promise<void> {
  if (!imageUrl || !imageUrl.startsWith(R2_PUBLIC_URL!)) {
    console.warn("deleteImage: URL inválida o no pertenece a R2 gestionado:", imageUrl);
    return;
  }
  try {
    const urlObject = new URL(imageUrl);
    const key = urlObject.pathname.substring(1); // Extrae la 'Key' (path sin / inicial)

    if (!key) {
      console.warn("deleteImage: No se pudo extraer la clave de la URL R2:", imageUrl);
      return;
    }

    const command = new DeleteObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: key,
    });

    console.log(`Eliminando objeto ${key} de R2 bucket ${R2_BUCKET_NAME}...`);
    await s3Client.send(command);
    console.log(`Objeto ${key} eliminado de R2.`);

  } catch (error: any) {
    console.error(`Error al eliminar objeto de R2 (${imageUrl}):`, error);
  }
}

/**
 * Genera una etiqueta automática única basada en las iniciales del producto.
 * 
 * Lógica:
 * - Producto multi-palabra ("Pizza Muzzarela") → iniciales: "PM"
 * - Producto una sola palabra + tiene categoría ("Muzzarela" cat "Pizza") → inicial categoría + inicial producto: "PM"
 * - Producto una sola palabra sin categoría ("Muzzarela") → primeras 2 letras: "MU"
 * 
 * Si hay colisión, expande con más letras de la última palabra: PM → PMU → PMUZ
 * Si sigue habiendo colisión, agrega números: PM2, PM3, PM4...
 */
export function generarEtiquetaAutomatica(
  productoNombre: string,
  categoriaNombre: string | null,
  etiquetasExistentes: Set<string>
): string {
  const palabras = productoNombre.trim().split(/\s+/).filter(p => p.length > 0)

  if (palabras.length === 0) return 'prod'

  let base: string
  let ultimaPalabra: string
  let letrasUsadas: number // cuántas letras de ultimaPalabra ya están en base

  if (palabras.length >= 2) {
    // Multi-palabra: inicial de cada palabra
    base = palabras.map(p => p[0]).join('').toUpperCase()
    ultimaPalabra = palabras[palabras.length - 1].toUpperCase()
    letrasUsadas = 1
  } else if (categoriaNombre && categoriaNombre.trim().length > 0) {
    // Una palabra + categoría: inicial categoría + inicial producto
    base = (categoriaNombre.trim()[0] + palabras[0][0]).toUpperCase()
    ultimaPalabra = palabras[0].toUpperCase()
    letrasUsadas = 1
  } else {
    // Una palabra sin categoría: primeras 2 letras
    base = palabras[0].substring(0, Math.min(2, palabras[0].length)).toUpperCase()
    ultimaPalabra = palabras[0].toUpperCase()
    letrasUsadas = Math.min(2, palabras[0].length)
  }

  // Intentar con la base directa
  if (!etiquetasExistentes.has(base.toLowerCase())) {
    return base.toLowerCase()
  }

  // Expandir con más letras de la última palabra (hasta 4 extras)
  let candidato = base
  for (let i = letrasUsadas; i < ultimaPalabra.length && i < letrasUsadas + 4; i++) {
    candidato = candidato + ultimaPalabra[i]
    if (!etiquetasExistentes.has(candidato.toLowerCase())) {
      return candidato.toLowerCase()
    }
  }

  // Fallback: agregar números incrementales a la base
  let counter = 2
  while (counter <= 999) {
    const numCandidato = `${base}${counter}`.toLowerCase()
    if (!etiquetasExistentes.has(numCandidato)) {
      return numCandidato
    }
    counter++
  }

  // Ultra fallback (prácticamente imposible de alcanzar)
  return `${base}${Date.now()}`.toLowerCase()
}

/** Rechaza cualquier imagen nueva inválida antes de subir nada a R2. */
function errorImagenesNuevas(image: string | undefined, imagenesExtra: string[] | undefined): string | null {
  for (const img of [image, ...(imagenesExtra ?? [])]) {
    if (img?.startsWith('data:')) {
      const error = errorImagenDataUrl(img)
      if (error) return error
    }
  }
  return null
}

async function guardarProductoAtomico(accion: (db: MySql2Database<Record<string, never>>) => Promise<Response>): Promise<Response> {
  try {
    return await drizzle(pool).transaction(async db => {
      const response = await accion(db)
      if (response.status >= 400) throw response
      return response
    })
  } catch (error) {
    if (error instanceof Response) return error
    throw error
  }
}

const gruposVariantesExtraSchema = z.array(z.object({
  titulo: z.string().trim().min(1).max(120),
  opciones: z.array(z.object({
    id: z.number().optional(),
    nombre: z.string().min(1).max(255),
    precio: z.number().min(0),
  })).max(100),
})).max(20)

const createProductSchema = z.object({
  activo: z.boolean().optional().default(true),
  nombre: z.string().trim().min(1).max(255),
  descripcion: z.string().max(255),
  precio: z.number().min(0),
  image: z.string().min(10).optional(),
  /** Fotos adicionales en orden: data URL (se sube), URL que el producto ya tenía o URL propia de R2 (se conserva). */
  imagenesExtra: z.array(z.string().min(10)).max(MAX_IMAGENES_EXTRA + 1).optional(),
  eventoSucursalId: z.number().int().positive().nullable().optional(),
  categoriaId: z.number().nullable().optional(),
  ingredienteIds: z.array(z.number().int().positive()).optional(),
  agregadoIds: z.array(z.number().int().positive()).optional(),
  agregadoIdsSecundarios: z.array(z.number().int().positive()).optional(),
  tituloVariantesPrimarias: z.string().trim().min(1).max(120).optional(),
  tituloVariantesSecundarias: z.string().trim().min(1).max(120).optional(),
  tituloExtrasPrimarios: z.string().trim().min(1).max(120).optional(),
  tituloExtrasSecundarios: z.string().trim().min(1).max(120).optional(),
  permiteNota: z.boolean().optional().default(false),
  tituloNota: z.string().trim().min(1).max(120).optional(),
  etiquetas: z.array(z.string().min(1).max(100)).optional(),
  puntosGanados: z.number().int().min(0).optional().default(0),
  puntosNecesarios: z.number().int().min(0).optional().default(0),
  soloCanjePuntos: z.boolean().optional().default(false),
  descuento: z.number().int().min(0).max(100).optional().default(0),
  descuentoFechaInicio: z.string().optional().nullable(),
  descuentoFechaFin: z.string().optional().nullable(),
  variantes: z.array(z.object({
    id: z.number().optional(),
    nombre: z.string().min(1).max(255),
    precio: z.number().min(0),
    // Costo de canje propio: null = el del producto, 0 = no se canjea; sin el campo se conserva.
    puntosNecesarios: z.number().int().min(0).max(2147483647).nullable().optional(),
  })).optional(),
  variantesSecundarias: z.array(z.object({
    id: z.number().optional(),
    nombre: z.string().min(1).max(255),
    precio: z.number().min(0),
  })).optional(),
  // Grupos 3+ en orden (posición 0 = grupo 3). Ausente = no tocar; [] = borrarlos.
  gruposVariantesExtra: gruposVariantesExtraSchema.optional(),
});

const updateProductSchema = z.object({
  id: z.number(),
  nombre: z.string().trim().min(1).max(255).optional(),
  descripcion: z.string().max(255).optional(),
  precio: z.number().min(0).optional(),
  image: z.string().min(10).optional(),
  eliminarImagen: z.boolean().optional(),
  imagenesExtra: z.array(z.string().min(10)).max(MAX_IMAGENES_EXTRA + 1).optional(),
  eventoSucursalId: z.number().int().positive().nullable().optional(),
  categoriaId: z.number().nullable().optional(),
  ingredienteIds: z.array(z.number().int().positive()).optional(),
  agregadoIds: z.array(z.number().int().positive()).optional(),
  agregadoIdsSecundarios: z.array(z.number().int().positive()).optional(),
  tituloVariantesPrimarias: z.string().trim().min(1).max(120).optional(),
  tituloVariantesSecundarias: z.string().trim().min(1).max(120).optional(),
  tituloExtrasPrimarios: z.string().trim().min(1).max(120).optional(),
  tituloExtrasSecundarios: z.string().trim().min(1).max(120).optional(),
  permiteNota: z.boolean().optional(),
  tituloNota: z.string().trim().min(1).max(120).optional(),
  activo: z.boolean().optional(),
  etiquetas: z.array(z.string().min(1).max(100)).optional(),
  puntosGanados: z.number().int().min(0).optional(),
  puntosNecesarios: z.number().int().min(0).optional(),
  soloCanjePuntos: z.boolean().optional(),
  descuento: z.number().int().min(0).max(100).optional(),
  descuentoFechaInicio: z.string().optional().nullable(),
  descuentoFechaFin: z.string().optional().nullable(),
  variantes: z.array(z.object({
    id: z.number().optional(),
    nombre: z.string().min(1).max(255),
    precio: z.number().min(0),
    // Costo de canje propio: null = el del producto, 0 = no se canjea; sin el campo se conserva.
    puntosNecesarios: z.number().int().min(0).max(2147483647).nullable().optional(),
  })).optional(),
  variantesSecundarias: z.array(z.object({
    id: z.number().optional(),
    nombre: z.string().min(1).max(255),
    precio: z.number().min(0),
  })).optional(),
  // Grupos 3+ en orden (posición 0 = grupo 3). Ausente = no tocar; [] = borrarlos.
  gruposVariantesExtra: gruposVariantesExtraSchema.optional(),
});

const productoRoute = new Hono()

  .use('*', authMiddleware)

  // Copia a R2 las fotos que vienen por URL (carta en JSON armada por un LLM).
  // Devuelve una entrada por URL, con `imagenUrl` o `error`; el alta decide qué hacer
  // con las que fallan sin abortar el resto.
  .post('/imagenes/desde-url', zValidator('json', z.object({
    urls: z.array(z.url({ protocol: /^https?$/i }).max(2048)).min(1).max(MAX_IMAGENES_EXTRA + 1),
  })), async (c) => {
    const restauranteId = (c as any).user.id
    const { urls } = c.req.valid('json')
    const imagenes: Array<{ url: string; imagenUrl?: string; error?: string }> = []

    for (const url of urls) {
      try {
        if (esImagenProductoPropia(restauranteId, url)) {
          imagenes.push({ url, imagenUrl: url })
          continue
        }
        const descargada = await descargarImagenRemota(url)
        const imagenUrl = await guardarImagenProductoImportada(restauranteId, descargada.contenido, descargada.mime)
        imagenes.push({ url, imagenUrl })
      } catch (error) {
        if (!(error instanceof ImagenRemotaInvalida)) console.error('Error importando imagen de producto:', error)
        imagenes.push({
          url,
          error: error instanceof ImagenRemotaInvalida ? error.message : 'No se pudo guardar la imagen',
        })
      }
    }

    return c.json({ success: true, imagenes }, 200)
  })

  // Obtener todos los productos del restaurante
  .get('/', async (c) => {
    const db = drizzle(pool)
    const restauranteId = (c as any).user.id

    const productos = await db
      .select({
        id: ProductoTable.id,
        restauranteId: ProductoTable.restauranteId,
        categoriaId: ProductoTable.categoriaId,
        nombre: ProductoTable.nombre,
        descripcion: ProductoTable.descripcion,
        precio: ProductoTable.precio,
        activo: ProductoTable.activo,
        eventoSucursalId: ProductoTable.eventoSucursalId,
        imagenUrl: ProductoTable.imagenUrl,
        imagenesExtra: ProductoTable.imagenesExtra,
        descuento: ProductoTable.descuento,
        descuentoFechaInicio: ProductoTable.descuentoFechaInicio,
        descuentoFechaFin: ProductoTable.descuentoFechaFin,
        tituloVariantesPrimarias: ProductoTable.tituloVariantesPrimarias,
        tituloVariantesSecundarias: ProductoTable.tituloVariantesSecundarias,
        titulosVariantesExtra: ProductoTable.titulosVariantesExtra,
        tituloExtrasPrimarios: ProductoTable.tituloExtrasPrimarios,
        tituloExtrasSecundarios: ProductoTable.tituloExtrasSecundarios,
        permiteNota: ProductoTable.permiteNota,
        tituloNota: ProductoTable.tituloNota,
        orden: ProductoTable.orden,
        esEjemplo: ProductoTable.esEjemplo,
        createdAt: ProductoTable.createdAt,
        categoria: {
          id: CategoriaTable.id,
          nombre: CategoriaTable.nombre,
          esBebida: CategoriaTable.esBebida,
        },
        puntosGanados: ProductoPuntosTable.puntosGanados,
        soloCanjePuntos: ProductoTable.soloCanjePuntos,
        puntosNecesarios: ProductoPuntosTable.puntosNecesarios
      })
      .from(ProductoTable)
      .leftJoin(CategoriaTable, eq(ProductoTable.categoriaId, CategoriaTable.id))
      .leftJoin(ProductoPuntosTable, eq(ProductoTable.id, ProductoPuntosTable.productoId))
      .where(eq(ProductoTable.restauranteId, restauranteId))
      .orderBy(ProductoTable.orden, ProductoTable.id)

    // Obtener ingredientes y etiquetas para cada producto
    const productosConDetalles = await Promise.all(
      productos.map(async (p) => {
        const [ingredientes, agregadosList, etiquetas, variantes] = await Promise.all([
          db
            .select({
              id: IngredienteTable.id,
              nombre: IngredienteTable.nombre,
            })
            .from(ProductoIngredienteTable)
            .innerJoin(IngredienteTable, eq(ProductoIngredienteTable.ingredienteId, IngredienteTable.id))
            .where(eq(ProductoIngredienteTable.productoId, p.id)),
          db
            .select({
              id: AgregadoTable.id,
              nombre: AgregadoTable.nombre,
              precio: AgregadoTable.precio,
              grupo: ProductoAgregadoTable.grupo,
            })
            .from(ProductoAgregadoTable)
            .innerJoin(AgregadoTable, eq(ProductoAgregadoTable.agregadoId, AgregadoTable.id))
            .where(eq(ProductoAgregadoTable.productoId, p.id)),
          db
            .select({
              id: EtiquetaTable.id,
              nombre: EtiquetaTable.nombre,
            })
            .from(EtiquetaTable)
            .where(eq(EtiquetaTable.productoId, p.id)),
          db
            .select({
              id: VarianteProductoTable.id,
              nombre: VarianteProductoTable.nombre,
              precio: VarianteProductoTable.precio,
              grupo: VarianteProductoTable.grupo,
              puntosNecesarios: VarianteProductoTable.puntosNecesarios,
            })
            .from(VarianteProductoTable)
            .where(eq(VarianteProductoTable.productoId, p.id)),
        ])

        return {
          ...p,
          imagenesExtra: leerImagenesExtra(p.imagenesExtra),
          categoria: p.categoria?.nombre || null,
          categoriaEsBebida: p.categoria?.esBebida ?? false,
          ingredientes: ingredientes,
          agregados: agregadosList,
          agregadosPrimarios: agregadosList.filter(a => a.grupo === 1),
          agregadosSecundarios: agregadosList.filter(a => a.grupo === 2),
          etiquetas: etiquetas,
          variantes: variantes.filter(v => v.grupo === 1),
          variantesSecundarias: variantes.filter(v => v.grupo === 2),
          gruposVariantesExtra: gruposVariantesExtra(variantes, p.titulosVariantesExtra),
        }
      })
    )

    return c.json({
      message: 'Productos obtenidos correctamente',
      success: true,
      productos: productosConDetalles
    }, 200)
  })

  .post('/create', zValidator('json', createProductSchema), async (c) => {
    return guardarProductoAtomico(async (db) => {
    const restauranteId = (c as any).user.id
    const { activo, nombre, descripcion, precio, image, imagenesExtra, categoriaId, ingredienteIds, agregadoIds, agregadoIdsSecundarios, etiquetas, puntosGanados, puntosNecesarios, descuento, descuentoFechaInicio, descuentoFechaFin, variantes, variantesSecundarias, tituloVariantesPrimarias, tituloVariantesSecundarias, tituloExtrasPrimarios, tituloExtrasSecundarios, permiteNota, tituloNota, eventoSucursalId } = c.req.valid('json')
    if (c.req.valid('json').soloCanjePuntos && !productoCanjeable(puntosNecesarios, variantes ?? [])) {
      return c.json({ success: false, message: 'Un producto sólo canjeable debe tener un costo en puntos mayor a cero' }, 400)
    }

    if (eventoSucursalId != null) {
      const [evento] = await db.select({ id: SucursalTable.id }).from(SucursalTable).where(and(
        eq(SucursalTable.id, eventoSucursalId), eq(SucursalTable.restauranteId, restauranteId), eq(SucursalTable.soloPos, true),
      )).limit(1)
      if (!evento) return c.json({ success: false, message: 'El evento no existe o no pertenece al restaurante' }, 400)
    }

    // Validar que la categoría pertenece al restaurante si se proporciona
    if (categoriaId) {
      const categoria = await db
        .select()
        .from(CategoriaTable)
        .where(and(
          eq(CategoriaTable.id, categoriaId),
          eq(CategoriaTable.restauranteId, restauranteId)
        ))
        .limit(1)

      if (categoria.length === 0) {
        return c.json({
          message: 'Categoría no encontrada o no pertenece al restaurante',
          success: false
        }, 400)
      }
    }

    const errorImagen = errorImagenesNuevas(image, imagenesExtra)
    if (errorImagen) return c.json({ success: false, message: errorImagen }, 400)
    const imagenes = await resolverImagenesProducto(
      { image, imagenesExtra },
      { imagenUrl: null, imagenesExtra: [] },
      saveImage,
      url => esImagenProductoPropia(restauranteId, url),
    )
    const newImageUrl = imagenes.imagenUrl ?? undefined
    const imagenesExtraGuardadas = imagenes.imagenesExtra ?? []

    const tieneVariantes = !!(variantes && variantes.length > 0);

    const product = await db.insert(ProductoTable).values({
      nombre,
      descripcion,
      precio: precio.toString(),
      imagenUrl: newImageUrl,
      imagenesExtra: imagenesExtraGuardadas.length > 0 ? imagenesExtraGuardadas : null,
      activo,
      soloCanjePuntos: c.req.valid('json').soloCanjePuntos,
      restauranteId,
      categoriaId: categoriaId || null,
      eventoSucursalId: eventoSucursalId ?? null,
      descuento: descuento || 0,
      descuentoFechaInicio: descuentoFechaInicio ? new Date(descuentoFechaInicio) : null,
      descuentoFechaFin: descuentoFechaFin ? new Date(descuentoFechaFin) : null,
      tieneVariantes: tieneVariantes,
      tituloVariantesPrimarias,
      tituloVariantesSecundarias,
      tituloExtrasPrimarios,
      tituloExtrasSecundarios,
      permiteNota,
      tituloNota,
    })

    const productoId = Number(product[0].insertId)

    // Insertar variantes si se proporcionaron
    if (tieneVariantes) {
      await db.insert(VarianteProductoTable).values(
        variantes!.map(v => ({
          productoId,
          nombre: v.nombre,
          precio: v.precio.toString(),
          grupo: 1,
          puntosNecesarios: v.puntosNecesarios ?? null,
        }))
      )
    }
    if (variantesSecundarias?.length) {
      await db.insert(VarianteProductoTable).values(
        variantesSecundarias.map(v => ({ productoId, nombre: v.nombre, precio: v.precio.toString(), grupo: 2 }))
      )
    }
    const gruposExtra = normalizarGruposEntrada(c.req.valid('json').gruposVariantesExtra ?? [])
    if (gruposExtra.length) {
      await db.update(ProductoTable).set({ titulosVariantesExtra: gruposExtra.map(g => g.titulo) }).where(eq(ProductoTable.id, productoId))
      await db.insert(VarianteProductoTable).values(gruposExtra.flatMap(g =>
        g.opciones.map(o => ({ productoId, nombre: o.nombre, precio: o.precio.toString(), grupo: g.grupo }))
      ))
    }

    // Asociar ingredientes si se proporcionaron
    if (ingredienteIds && ingredienteIds.length > 0) {
      // Verificar que todos los ingredientes pertenecen al restaurante
      const ingredientes = await db
        .select()
        .from(IngredienteTable)
        .where(and(
          eq(IngredienteTable.restauranteId, restauranteId)
        ))

      const ingredientesValidos = ingredientes
        .filter(ing => ingredienteIds.includes(ing.id))
        .map(ing => ing.id)

      if (ingredientesValidos.length > 0) {
        await db.insert(ProductoIngredienteTable).values(
          ingredientesValidos.map(ingredienteId => ({
            productoId,
            ingredienteId,
          }))
        )
      }
    }

    // Asociar agregados si se proporcionaron
    const todosAgregadoIds = Array.from(new Set([...(agregadoIds ?? []), ...(agregadoIdsSecundarios ?? [])]))
    if (todosAgregadoIds.length > 0) {
      const agregados = await db
        .select()
        .from(AgregadoTable)
        .where(eq(AgregadoTable.restauranteId, restauranteId))

      const agregadosValidos = agregados
        .filter(agr => todosAgregadoIds.includes(agr.id))
        .map(agr => agr.id)

      if (agregadosValidos.length > 0) {
        await db.insert(ProductoAgregadoTable).values(
          agregadosValidos.map(agregadoId => ({
            productoId,
            agregadoId,
            grupo: agregadoIdsSecundarios?.includes(agregadoId) ? 2 : 1,
          }))
        )
      }
    }

    // Obtener todas las etiquetas existentes del restaurante para validar unicidad
    const todasEtiquetas = await db
      .select({ nombre: EtiquetaTable.nombre })
      .from(EtiquetaTable)
      .where(eq(EtiquetaTable.restauranteId, restauranteId))
    const etiquetasExistentesSet = new Set(todasEtiquetas.map(e => e.nombre))

    // Generar etiqueta automática por iniciales
    let categoriaNombre: string | null = null
    if (categoriaId) {
      const cat = await db
        .select({ nombre: CategoriaTable.nombre })
        .from(CategoriaTable)
        .where(eq(CategoriaTable.id, categoriaId))
        .limit(1)
      categoriaNombre = cat.length > 0 ? cat[0].nombre : null
    }

    const etiquetaAuto = generarEtiquetaAutomatica(nombre, categoriaNombre, etiquetasExistentesSet)
    etiquetasExistentesSet.add(etiquetaAuto)

    const etiquetasAInsertar: { restauranteId: number, productoId: number, nombre: string }[] = [
      { restauranteId, productoId, nombre: etiquetaAuto }
    ]

    // Asociar etiquetas manuales adicionales si se proporcionaron
    if (etiquetas && etiquetas.length > 0) {
      const etiquetasNormalizadas = [...new Set(etiquetas.map(e => e.trim().toLowerCase()))]

      // Filtrar las que ya existen (incluyendo la auto-generada)
      const duplicadas = etiquetasNormalizadas.filter(e => etiquetasExistentesSet.has(e))
      const nuevas = etiquetasNormalizadas.filter(e => !etiquetasExistentesSet.has(e))

      if (duplicadas.length > 0) {
        return c.json({
          message: `Las siguientes etiquetas ya están en uso: ${duplicadas.join(', ')}`,
          success: false,
          etiquetasDuplicadas: duplicadas,
        }, 400)
      }

      nuevas.forEach(nombre => {
        etiquetasAInsertar.push({ restauranteId, productoId, nombre })
      })
    }

    await db.insert(EtiquetaTable).values(etiquetasAInsertar)

    if (puntosGanados || puntosNecesarios) {
      await db.insert(ProductoPuntosTable).values({
        restauranteId,
        productoId,
        puntosGanados: puntosGanados || 0,
        puntosNecesarios: puntosNecesarios || 0
      })
    }

    const opcionesGuardadas = await db.select().from(VarianteProductoTable).where(eq(VarianteProductoTable.productoId, productoId))
    const [titulosGuardados] = await db.select({ t: ProductoTable.titulosVariantesExtra }).from(ProductoTable).where(eq(ProductoTable.id, productoId))
    return c.json({ message: 'Producto creado correctamente', success: true, data: product, productoId, imagenUrl: newImageUrl ?? null, imagenesExtra: imagenesExtraGuardadas,
      variantes: opcionesGuardadas.filter(v => v.grupo === 1), variantesSecundarias: opcionesGuardadas.filter(v => v.grupo === 2), gruposVariantesExtra: gruposVariantesExtra(opcionesGuardadas, titulosGuardados?.t), etiquetaAutoGenerada: etiquetaAuto }, 200)
    })
  })

  .put('/update', zValidator('json', updateProductSchema), async (c) => {
    // Extras quitadas: se borran de R2 recién cuando la transacción confirmó.
    let huerfanas: string[] = []
    const respuesta = await guardarProductoAtomico(async (db) => {
    const restauranteId = (c as any).user.id
    const { id, nombre, descripcion, precio, image, eliminarImagen, imagenesExtra, categoriaId, ingredienteIds, agregadoIds, agregadoIdsSecundarios, activo, etiquetas, puntosGanados, puntosNecesarios, descuento, descuentoFechaInicio, descuentoFechaFin, variantes, variantesSecundarias, tituloVariantesPrimarias, tituloVariantesSecundarias, tituloExtrasPrimarios, tituloExtrasSecundarios, permiteNota, tituloNota, eventoSucursalId } = c.req.valid('json')

    const [productoActual] = await db.select({ id: ProductoTable.id, imagenUrl: ProductoTable.imagenUrl, imagenesExtra: ProductoTable.imagenesExtra, soloCanjePuntos: ProductoTable.soloCanjePuntos }).from(ProductoTable)
      .where(and(eq(ProductoTable.id, id), eq(ProductoTable.restauranteId, restauranteId))).limit(1)
    if (!productoActual) return c.json({ success: false, message: 'Producto no encontrado' }, 404)
    if (c.req.valid('json').soloCanjePuntos ?? productoActual.soloCanjePuntos) {
      const [configPuntos] = puntosNecesarios === undefined
        ? await db.select({ puntosNecesarios: ProductoPuntosTable.puntosNecesarios }).from(ProductoPuntosTable)
          .where(and(eq(ProductoPuntosTable.productoId, id), eq(ProductoPuntosTable.restauranteId, restauranteId))).limit(1)
        : []
      // El costo puede estar en las variantes: las enviadas (sin `puntosNecesarios`, conservan el guardado) o las actuales.
      const guardadas = await db.select({ id: VarianteProductoTable.id, puntosNecesarios: VarianteProductoTable.puntosNecesarios, activo: VarianteProductoTable.activo })
        .from(VarianteProductoTable).where(and(eq(VarianteProductoTable.productoId, id), eq(VarianteProductoTable.grupo, 1)))
      const variantesFinales = variantes === undefined
        ? guardadas
        : variantes.map(v => ({ puntosNecesarios: v.puntosNecesarios !== undefined ? v.puntosNecesarios : (guardadas.find(g => g.id === v.id)?.puntosNecesarios ?? null) }))
      if (!productoCanjeable(puntosNecesarios ?? configPuntos?.puntosNecesarios ?? 0, variantesFinales)) {
        return c.json({ success: false, message: 'Un producto sólo canjeable debe tener un costo en puntos mayor a cero' }, 400)
      }
    }

    if (eventoSucursalId != null) {
      const [evento] = await db.select({ id: SucursalTable.id }).from(SucursalTable).where(and(
        eq(SucursalTable.id, eventoSucursalId), eq(SucursalTable.restauranteId, restauranteId), eq(SucursalTable.soloPos, true),
      )).limit(1)
      if (!evento) return c.json({ success: false, message: 'El evento no existe o no pertenece al restaurante' }, 400)
    }

    // Validar que la categoría pertenece al restaurante si se proporciona
    if (categoriaId !== undefined) {
      if (categoriaId === null) {
        // Permitir establecer categoriaId a null
      } else {
        const categoria = await db
          .select()
          .from(CategoriaTable)
          .where(and(
            eq(CategoriaTable.id, categoriaId),
            eq(CategoriaTable.restauranteId, restauranteId)
          ))
          .limit(1)

        if (categoria.length === 0) {
          return c.json({
            message: 'Categoría no encontrada o no pertenece al restaurante',
            success: false
          }, 400)
        }
      }
    }

    const errorImagen = errorImagenesNuevas(image, imagenesExtra)
    if (errorImagen) return c.json({ success: false, message: errorImagen }, 400)
    const imagenes = await resolverImagenesProducto(
      { image, eliminarImagen, imagenesExtra },
      { imagenUrl: productoActual.imagenUrl, imagenesExtra: leerImagenesExtra(productoActual.imagenesExtra) },
      saveImage,
      url => esImagenProductoPropia(restauranteId, url),
    )
    huerfanas = imagenes.huerfanas
    const newImageUrl = imagenes.imagenUrl ?? undefined

    const updateData: { [key: string]: any } = {};
    if (nombre !== undefined) updateData.nombre = nombre;
    if (descripcion !== undefined) updateData.descripcion = descripcion;
    if (precio !== undefined) updateData.precio = precio;
    if (imagenes.imagenUrl !== undefined) updateData.imagenUrl = imagenes.imagenUrl;
    if (imagenes.imagenesExtra !== undefined) updateData.imagenesExtra = imagenes.imagenesExtra.length > 0 ? imagenes.imagenesExtra : null;
    if (categoriaId !== undefined) updateData.categoriaId = categoriaId;
    if (activo !== undefined) updateData.activo = activo;
    if (c.req.valid('json').soloCanjePuntos !== undefined) updateData.soloCanjePuntos = c.req.valid('json').soloCanjePuntos;
    if (eventoSucursalId !== undefined) updateData.eventoSucursalId = eventoSucursalId;
    if (descuento !== undefined) updateData.descuento = descuento;
    if (descuentoFechaInicio !== undefined) updateData.descuentoFechaInicio = descuentoFechaInicio ? new Date(descuentoFechaInicio) : null;
    if (descuentoFechaFin !== undefined) updateData.descuentoFechaFin = descuentoFechaFin ? new Date(descuentoFechaFin) : null;
    if (tituloVariantesPrimarias !== undefined) updateData.tituloVariantesPrimarias = tituloVariantesPrimarias;
    if (tituloVariantesSecundarias !== undefined) updateData.tituloVariantesSecundarias = tituloVariantesSecundarias;
    if (tituloExtrasPrimarios !== undefined) updateData.tituloExtrasPrimarios = tituloExtrasPrimarios;
    if (tituloExtrasSecundarios !== undefined) updateData.tituloExtrasSecundarios = tituloExtrasSecundarios;
    if (permiteNota !== undefined) updateData.permiteNota = permiteNota;
    if (tituloNota !== undefined) updateData.tituloNota = tituloNota;

    // Si se enviaron variantes, actualizar el flag
    if (variantes !== undefined) {
      updateData.tieneVariantes = variantes.length > 0;
    }

    if (Object.keys(updateData).length > 0) {
      await db.update(ProductoTable)
        .set(updateData)
        .where(and(eq(ProductoTable.id, id), eq(ProductoTable.restauranteId, restauranteId)))
    }

    // Actualizar variantes si se proporcionaron
    if (variantes !== undefined) {
      const variantesIdsNuevas = variantes.filter(v => v.id).map(v => v.id!);
      
      // 1. Eliminar variantes que ya no están en el array
      if (variantesIdsNuevas.length > 0) {
        await db.delete(VarianteProductoTable)
          .where(and(
            eq(VarianteProductoTable.productoId, id),
            eq(VarianteProductoTable.grupo, 1),
            notInArray(VarianteProductoTable.id, variantesIdsNuevas)
          ));
      } else {
        await db.delete(VarianteProductoTable)
          .where(and(eq(VarianteProductoTable.productoId, id), eq(VarianteProductoTable.grupo, 1)));
      }

      // 2. Insertar o actualizar variantes
      for (const variante of variantes) {
        if (variante.id) {
          // Actualizar existente
          await db.update(VarianteProductoTable)
            .set({ 
              nombre: variante.nombre, 
              precio: variante.precio.toString(),
              grupo: 1,
              ...(variante.puntosNecesarios !== undefined ? { puntosNecesarios: variante.puntosNecesarios } : {}),
            })
            .where(and(
              eq(VarianteProductoTable.id, variante.id),
              eq(VarianteProductoTable.productoId, id)
            ));
        } else {
          // Insertar nueva
          await db.insert(VarianteProductoTable).values({
            productoId: id,
            nombre: variante.nombre,
            precio: variante.precio.toString(),
            grupo: 1,
            puntosNecesarios: variante.puntosNecesarios ?? null,
          });
        }
      }
    }

    // El segundo grupo se administra por separado para que `variantes` conserve su
    // significado histórico en clientes viejos.
    if (variantesSecundarias !== undefined) {
      const ids = variantesSecundarias.filter(v => v.id).map(v => v.id!)
      if (ids.length) {
        await db.delete(VarianteProductoTable).where(and(
          eq(VarianteProductoTable.productoId, id), eq(VarianteProductoTable.grupo, 2),
          notInArray(VarianteProductoTable.id, ids),
        ))
      } else {
        await db.delete(VarianteProductoTable).where(and(eq(VarianteProductoTable.productoId, id), eq(VarianteProductoTable.grupo, 2)))
      }
      for (const variante of variantesSecundarias) {
        if (variante.id) {
          await db.update(VarianteProductoTable).set({ nombre: variante.nombre, precio: variante.precio.toString(), grupo: 2 })
            .where(and(eq(VarianteProductoTable.id, variante.id), eq(VarianteProductoTable.productoId, id), eq(VarianteProductoTable.grupo, 2)))
        } else {
          await db.insert(VarianteProductoTable).values({ productoId: id, nombre: variante.nombre, precio: variante.precio.toString(), grupo: 2 })
        }
      }
    }

    // Grupos extra (3+): la posición define el grupo, así que una opción puede cambiar de grupo
    // si el dueño quita uno del medio.
    const gruposExtraEntrada = c.req.valid('json').gruposVariantesExtra
    if (gruposExtraEntrada !== undefined) {
      const gruposExtra = normalizarGruposEntrada(gruposExtraEntrada)
      const idsConservados = gruposExtra.flatMap(g => g.opciones.map(o => o.id).filter((x): x is number => !!x))
      await db.delete(VarianteProductoTable).where(and(
        eq(VarianteProductoTable.productoId, id), gte(VarianteProductoTable.grupo, 3),
        ...(idsConservados.length ? [notInArray(VarianteProductoTable.id, idsConservados)] : []),
      ))
      for (const g of gruposExtra) {
        for (const o of g.opciones) {
          if (o.id) {
            await db.update(VarianteProductoTable).set({ nombre: o.nombre, precio: o.precio.toString(), grupo: g.grupo })
              .where(and(eq(VarianteProductoTable.id, o.id), eq(VarianteProductoTable.productoId, id), gte(VarianteProductoTable.grupo, 3)))
          } else {
            await db.insert(VarianteProductoTable).values({ productoId: id, nombre: o.nombre, precio: o.precio.toString(), grupo: g.grupo })
          }
        }
      }
      await db.update(ProductoTable).set({ titulosVariantesExtra: gruposExtra.length ? gruposExtra.map(g => g.titulo) : null })
        .where(and(eq(ProductoTable.id, id), eq(ProductoTable.restauranteId, restauranteId)))
    }

    // Actualizar ingredientes si se proporcionaron
    if (ingredienteIds !== undefined) {
      // Eliminar relaciones existentes
      await db
        .delete(ProductoIngredienteTable)
        .where(eq(ProductoIngredienteTable.productoId, id))

      // Crear nuevas relaciones si hay ingredientes
      if (ingredienteIds.length > 0) {
        // Verificar que todos los ingredientes pertenecen al restaurante
        const ingredientes = await db
          .select()
          .from(IngredienteTable)
          .where(and(
            eq(IngredienteTable.restauranteId, restauranteId)
          ))

        const ingredientesValidos = ingredientes
          .filter(ing => ingredienteIds.includes(ing.id))
          .map(ing => ing.id)

        if (ingredientesValidos.length > 0) {
          await db.insert(ProductoIngredienteTable).values(
            ingredientesValidos.map(ingredienteId => ({
              productoId: id,
              ingredienteId,
            }))
          )
        }
      }
    }

    // Actualizar agregados si se proporcionaron
    if (agregadoIds !== undefined || agregadoIdsSecundarios !== undefined) {
      // Un admin anterior sólo envía `agregadoIds`. En ese caso conservamos el
      // grupo existente para no degradar silenciosamente extras secundarios.
      const gruposExistentes = agregadoIdsSecundarios === undefined
        ? await db.select({ agregadoId: ProductoAgregadoTable.agregadoId, grupo: ProductoAgregadoTable.grupo })
            .from(ProductoAgregadoTable)
            .where(eq(ProductoAgregadoTable.productoId, id))
        : []
      await db
        .delete(ProductoAgregadoTable)
        .where(eq(ProductoAgregadoTable.productoId, id))

      const primarios = agregadoIds ?? []
      const secundarios = agregadoIdsSecundarios ?? gruposExistentes
        .filter(relacion => relacion.grupo === 2 && primarios.includes(relacion.agregadoId))
        .map(relacion => relacion.agregadoId)
      const todosAgregadoIds = Array.from(new Set([...primarios, ...secundarios]))
      if (todosAgregadoIds.length > 0) {
        const agregados = await db
          .select()
          .from(AgregadoTable)
          .where(eq(AgregadoTable.restauranteId, restauranteId))

        const agregadosValidos = agregados
          .filter(agr => todosAgregadoIds.includes(agr.id))
          .map(agr => agr.id)

        if (agregadosValidos.length > 0) {
          await db.insert(ProductoAgregadoTable).values(
            agregadosValidos.map(agregadoId => ({
              productoId: id,
              agregadoId,
              grupo: secundarios.includes(agregadoId) ? 2 : 1,
            }))
          )
        }
      }
    }

    // Actualizar etiquetas si se proporcionaron
    if (etiquetas !== undefined) {
      // Eliminar etiquetas existentes del producto
      await db
        .delete(EtiquetaTable)
        .where(eq(EtiquetaTable.productoId, id))

      // Crear nuevas etiquetas si hay
      if (etiquetas.length > 0) {
        const etiquetasNormalizadas = [...new Set(etiquetas.map(e => e.trim().toLowerCase()))]

        // Verificar que ninguna etiqueta ya existe para OTRO producto del restaurante
        const etiquetasExistentes = await db
          .select()
          .from(EtiquetaTable)
          .where(and(
            eq(EtiquetaTable.restauranteId, restauranteId),
            inArray(EtiquetaTable.nombre, etiquetasNormalizadas)
          ))

        if (etiquetasExistentes.length > 0) {
          const nombresOcupados = etiquetasExistentes.map(e => e.nombre)
          return c.json({
            message: `Las siguientes etiquetas ya están en uso por otro producto: ${nombresOcupados.join(', ')}`,
            success: false,
            etiquetasDuplicadas: nombresOcupados,
          }, 400)
        }

        await db.insert(EtiquetaTable).values(
          etiquetasNormalizadas.map(nombre => ({
            restauranteId,
            productoId: id,
            nombre,
          }))
        )
      }
    }

    if (puntosGanados !== undefined || puntosNecesarios !== undefined) {
      const existente = await db.select().from(ProductoPuntosTable).where(eq(ProductoPuntosTable.productoId, id)).limit(1);
      if (existente.length > 0) {
        const updatePuntos: any = {};
        if (puntosGanados !== undefined) updatePuntos.puntosGanados = puntosGanados;
        if (puntosNecesarios !== undefined) updatePuntos.puntosNecesarios = puntosNecesarios;
        await db.update(ProductoPuntosTable).set(updatePuntos).where(eq(ProductoPuntosTable.productoId, id));
      } else {
        await db.insert(ProductoPuntosTable).values({
          restauranteId,
          productoId: id,
          puntosGanados: puntosGanados || 0,
          puntosNecesarios: puntosNecesarios || 0
        })
      }
    }

    const opcionesGuardadas = await db.select().from(VarianteProductoTable).where(eq(VarianteProductoTable.productoId, id))
    const [titulosGuardados] = await db.select({ t: ProductoTable.titulosVariantesExtra }).from(ProductoTable).where(eq(ProductoTable.id, id))
    return c.json({ message: 'Producto actualizado correctamente', success: true,
      ...(newImageUrl ? { imagenUrl: newImageUrl } : {}), ...(imagenes.imagenesExtra ? { imagenesExtra: imagenes.imagenesExtra } : {}),
      variantes: opcionesGuardadas.filter(v => v.grupo === 1), variantesSecundarias: opcionesGuardadas.filter(v => v.grupo === 2), gruposVariantesExtra: gruposVariantesExtra(opcionesGuardadas, titulosGuardados?.t) }, 200)
    })
    if (respuesta.ok && huerfanas.length > 0) await Promise.all(huerfanas.map(deleteImage))
    return respuesta
  })

  // Buscar productos por etiqueta
  .get('/buscar-etiqueta', async (c) => {
    const db = drizzle(pool)
    const restauranteId = (c as any).user.id
    const query = c.req.query('q')

    if (!query || query.trim().length === 0) {
      return c.json({ message: 'Se requiere un término de búsqueda', success: false }, 400)
    }

    const termino = query.trim().toLowerCase()

    // Buscar etiquetas que coincidan
    const etiquetasEncontradas = await db
      .select({
        productoId: EtiquetaTable.productoId,
        etiquetaNombre: EtiquetaTable.nombre,
      })
      .from(EtiquetaTable)
      .where(and(
        eq(EtiquetaTable.restauranteId, restauranteId),
        like(EtiquetaTable.nombre, `%${termino}%`)
      ))

    if (etiquetasEncontradas.length === 0) {
      return c.json({ message: 'No se encontraron productos con esa etiqueta', success: true, productos: [] }, 200)
    }

    const productoIds = [...new Set(etiquetasEncontradas.map(e => e.productoId))]

    const productos = await db
      .select({
        id: ProductoTable.id,
        restauranteId: ProductoTable.restauranteId,
        categoriaId: ProductoTable.categoriaId,
        nombre: ProductoTable.nombre,
        descripcion: ProductoTable.descripcion,
        precio: ProductoTable.precio,
        activo: ProductoTable.activo,
        eventoSucursalId: ProductoTable.eventoSucursalId,
        imagenUrl: ProductoTable.imagenUrl,
        imagenesExtra: ProductoTable.imagenesExtra,
        descuento: ProductoTable.descuento,
        tituloVariantesPrimarias: ProductoTable.tituloVariantesPrimarias,
        tituloVariantesSecundarias: ProductoTable.tituloVariantesSecundarias,
        titulosVariantesExtra: ProductoTable.titulosVariantesExtra,
        tituloExtrasPrimarios: ProductoTable.tituloExtrasPrimarios,
        tituloExtrasSecundarios: ProductoTable.tituloExtrasSecundarios,
        permiteNota: ProductoTable.permiteNota,
        tituloNota: ProductoTable.tituloNota,
        createdAt: ProductoTable.createdAt,
        categoria: {
          id: CategoriaTable.id,
          nombre: CategoriaTable.nombre,
          esBebida: CategoriaTable.esBebida,
        }
      })
      .from(ProductoTable)
      .leftJoin(CategoriaTable, eq(ProductoTable.categoriaId, CategoriaTable.id))
      .where(and(
        eq(ProductoTable.restauranteId, restauranteId),
        inArray(ProductoTable.id, productoIds)
      ))

    const productosConDetalles = await Promise.all(
      productos.map(async (p) => {
        const [ingredientes, agregadosList, etiquetas, variantes] = await Promise.all([
          db
            .select({
              id: IngredienteTable.id,
              nombre: IngredienteTable.nombre,
            })
            .from(ProductoIngredienteTable)
            .innerJoin(IngredienteTable, eq(ProductoIngredienteTable.ingredienteId, IngredienteTable.id))
            .where(eq(ProductoIngredienteTable.productoId, p.id)),
          db
            .select({
              id: AgregadoTable.id,
              nombre: AgregadoTable.nombre,
              precio: AgregadoTable.precio,
              grupo: ProductoAgregadoTable.grupo,
            })
            .from(ProductoAgregadoTable)
            .innerJoin(AgregadoTable, eq(ProductoAgregadoTable.agregadoId, AgregadoTable.id))
            .where(eq(ProductoAgregadoTable.productoId, p.id)),
          db
            .select({
              id: EtiquetaTable.id,
              nombre: EtiquetaTable.nombre,
            })
            .from(EtiquetaTable)
            .where(eq(EtiquetaTable.productoId, p.id)),
          db
            .select({
              id: VarianteProductoTable.id,
              nombre: VarianteProductoTable.nombre,
              precio: VarianteProductoTable.precio,
              grupo: VarianteProductoTable.grupo,
              puntosNecesarios: VarianteProductoTable.puntosNecesarios,
            })
            .from(VarianteProductoTable)
            .where(eq(VarianteProductoTable.productoId, p.id)),
        ])

        return {
          ...p,
          imagenesExtra: leerImagenesExtra(p.imagenesExtra),
          categoria: p.categoria?.nombre || null,
          categoriaEsBebida: p.categoria?.esBebida ?? false,
          ingredientes,
          agregados: agregadosList,
          agregadosPrimarios: agregadosList.filter(a => a.grupo === 1),
          agregadosSecundarios: agregadosList.filter(a => a.grupo === 2),
          etiquetas,
          variantes: variantes.filter(v => v.grupo === 1),
          variantesSecundarias: variantes.filter(v => v.grupo === 2),
          gruposVariantesExtra: gruposVariantesExtra(variantes, p.titulosVariantesExtra),
        }
      })
    )

    return c.json({
      message: 'Productos encontrados',
      success: true,
      productos: productosConDetalles,
    }, 200)
  })

  // Obtener todas las etiquetas del restaurante
  .get('/etiquetas', async (c) => {
    const db = drizzle(pool)
    const restauranteId = (c as any).user.id

    const etiquetas = await db
      .select({
        id: EtiquetaTable.id,
        nombre: EtiquetaTable.nombre,
        productoId: EtiquetaTable.productoId,
        productoNombre: ProductoTable.nombre,
      })
      .from(EtiquetaTable)
      .innerJoin(ProductoTable, eq(EtiquetaTable.productoId, ProductoTable.id))
      .where(eq(EtiquetaTable.restauranteId, restauranteId))
      .orderBy(EtiquetaTable.nombre)

    return c.json({
      message: 'Etiquetas obtenidas correctamente',
      success: true,
      etiquetas,
    }, 200)
  })

  // Asignar etiquetas automáticas a todos los productos que no tengan ninguna
  .post('/backfill-etiquetas', async (c) => {
    const db = drizzle(pool)
    const restauranteId = (c as any).user.id

    // Obtener IDs de productos que YA tienen al menos una etiqueta
    const productosConEtiqueta = await db
      .select({ productoId: EtiquetaTable.productoId })
      .from(EtiquetaTable)
      .where(eq(EtiquetaTable.restauranteId, restauranteId))
    const idsConEtiqueta = new Set(productosConEtiqueta.map(e => e.productoId))

    // Obtener todos los productos del restaurante con su categoría
    const todosProductos = await db
      .select({
        id: ProductoTable.id,
        nombre: ProductoTable.nombre,
        categoriaId: ProductoTable.categoriaId,
        categoriaNombre: CategoriaTable.nombre,
      })
      .from(ProductoTable)
      .leftJoin(CategoriaTable, eq(ProductoTable.categoriaId, CategoriaTable.id))
      .where(eq(ProductoTable.restauranteId, restauranteId))

    // Filtrar los que NO tienen etiqueta
    const productosSinEtiqueta = todosProductos.filter(p => !idsConEtiqueta.has(p.id))

    if (productosSinEtiqueta.length === 0) {
      return c.json({
        message: 'Todos los productos ya tienen etiquetas asignadas',
        success: true,
        asignadas: 0,
      }, 200)
    }

    // Obtener todas las etiquetas existentes para validar unicidad
    const todasEtiquetas = await db
      .select({ nombre: EtiquetaTable.nombre })
      .from(EtiquetaTable)
      .where(eq(EtiquetaTable.restauranteId, restauranteId))
    const etiquetasExistentesSet = new Set(todasEtiquetas.map(e => e.nombre))

    // Generar e insertar etiqueta para cada producto sin etiqueta
    const etiquetasGeneradas: { productoId: number, productoNombre: string, etiqueta: string }[] = []
    const valoresAInsertar: { restauranteId: number, productoId: number, nombre: string }[] = []

    for (const producto of productosSinEtiqueta) {
      const etiquetaAuto = generarEtiquetaAutomatica(
        producto.nombre,
        producto.categoriaNombre ?? null,
        etiquetasExistentesSet
      )

      // Agregar al set para que la siguiente iteración la vea como ocupada
      etiquetasExistentesSet.add(etiquetaAuto)

      valoresAInsertar.push({
        restauranteId,
        productoId: producto.id,
        nombre: etiquetaAuto,
      })

      etiquetasGeneradas.push({
        productoId: producto.id,
        productoNombre: producto.nombre,
        etiqueta: etiquetaAuto,
      })
    }

    // Insertar todas las etiquetas en batch
    if (valoresAInsertar.length > 0) {
      await db.insert(EtiquetaTable).values(valoresAInsertar)
    }

    return c.json({
      message: `Se asignaron etiquetas a ${etiquetasGeneradas.length} producto(s)`,
      success: true,
      asignadas: etiquetasGeneradas.length,
      etiquetas: etiquetasGeneradas,
    }, 200)
  })

  .put('/bulk-descuento', zValidator('json', z.object({
    productoIds: z.array(z.number().int().positive()),
    descuento: z.number().int().min(0).max(100),
    descuentoFechaInicio: z.string().optional().nullable(),
    descuentoFechaFin: z.string().optional().nullable(),
  })), async (c) => {
    const db = drizzle(pool)
    const restauranteId = (c as any).user.id
    const { productoIds, descuento, descuentoFechaInicio, descuentoFechaFin } = c.req.valid('json')

    if (productoIds.length === 0) {
      return c.json({ success: true, updated: 0 }, 200)
    }

    await db.update(ProductoTable)
      .set({
        descuento,
        descuentoFechaInicio: descuentoFechaInicio ? new Date(descuentoFechaInicio) : null,
        descuentoFechaFin: descuentoFechaFin ? new Date(descuentoFechaFin) : null,
      })
      .where(and(
        inArray(ProductoTable.id, productoIds),
        eq(ProductoTable.restauranteId, restauranteId)
      ))

    return c.json({ success: true, updated: productoIds.length }, 200)
  })

  // Reordenar productos (drag & drop): recibe los IDs en el orden deseado y les asigna
  // un `orden` incremental. Pensado para reordenar los productos de una categoría.
  .put('/reorder', zValidator('json', z.object({
    productoIds: z.array(z.number().int().positive()).min(1),
  })), async (c) => {
    const db = drizzle(pool)
    const restauranteId = (c as any).user.id
    const { productoIds } = c.req.valid('json')

    // Validar que todos los productos pertenecen al restaurante
    const propios = await db
      .select({ id: ProductoTable.id })
      .from(ProductoTable)
      .where(and(
        inArray(ProductoTable.id, productoIds),
        eq(ProductoTable.restauranteId, restauranteId),
      ))
    const idsPropios = new Set(propios.map(p => p.id))
    if (idsPropios.size !== productoIds.length) {
      return c.json({ message: 'Algunos productos no pertenecen al restaurante', success: false }, 400)
    }

    // Asignar orden = posición en el array
    await Promise.all(
      productoIds.map((id, index) =>
        db.update(ProductoTable)
          .set({ orden: index })
          .where(and(eq(ProductoTable.id, id), eq(ProductoTable.restauranteId, restauranteId)))
      )
    )

    return c.json({ message: 'Orden actualizado correctamente', success: true, updated: productoIds.length }, 200)
  })

  // Eliminar varios productos a la vez. Sigue la misma lógica que el borrado
  // individual: los productos con pedidos asociados (historial) no se eliminan
  // y se devuelven en `bloqueados` para que el admin los desactive en su lugar.
  .delete('/bulk-delete', zValidator('json', z.object({
    productoIds: z.array(z.number().int().positive()).min(1),
  })), async (c) => {
    const db = drizzle(pool)
    const restauranteId = (c as any).user.id
    const { productoIds } = c.req.valid('json')

    // Validar que todos los productos pertenecen al restaurante
    const productos = await db
      .select({
        id: ProductoTable.id,
        nombre: ProductoTable.nombre,
        imagenUrl: ProductoTable.imagenUrl,
        imagenesExtra: ProductoTable.imagenesExtra,
      })
      .from(ProductoTable)
      .where(and(
        inArray(ProductoTable.id, productoIds),
        eq(ProductoTable.restauranteId, restauranteId)
      ))

    if (productos.length === 0) {
      return c.json({ message: 'Productos no encontrados', success: false }, 404)
    }

    // Verificar items de pedido asociados en todas las tablas de pedidos
    const [items, itemsUnificados, itemsDelivery, itemsTakeaway] = await Promise.all([
      db.select({ productoId: ItemPedidoTable.productoId }).from(ItemPedidoTable).where(inArray(ItemPedidoTable.productoId, productoIds)),
      db.select({ productoId: ItemPedidoUnificadoTable.productoId }).from(ItemPedidoUnificadoTable).where(inArray(ItemPedidoUnificadoTable.productoId, productoIds)),
      db.select({ productoId: ItemPedidoDeliveryTable.productoId }).from(ItemPedidoDeliveryTable).where(inArray(ItemPedidoDeliveryTable.productoId, productoIds)),
      db.select({ productoId: ItemPedidoTakeawayTable.productoId }).from(ItemPedidoTakeawayTable).where(inArray(ItemPedidoTakeawayTable.productoId, productoIds)),
    ])

    const idsConPedidos = new Set([
      ...items.map(i => i.productoId),
      ...itemsUnificados.map(i => i.productoId),
      ...itemsDelivery.map(i => i.productoId),
      ...itemsTakeaway.map(i => i.productoId),
    ])

    const bloqueados = productos.filter(p => idsConPedidos.has(p.id))
    const aEliminar = productos.filter(p => !idsConPedidos.has(p.id))

    if (aEliminar.length > 0) {
      const ids = aEliminar.map(p => p.id)
      await db.transaction(async (tx) => {
        // Limpiar relaciones. Las variantes se borran solas por FK con cascade.
        await tx.delete(EtiquetaTable).where(inArray(EtiquetaTable.productoId, ids))
        await tx.delete(ProductoIngredienteTable).where(inArray(ProductoIngredienteTable.productoId, ids))
        await tx.delete(ProductoAgregadoTable).where(inArray(ProductoAgregadoTable.productoId, ids))
        await tx.delete(ProductoPuntosTable).where(inArray(ProductoPuntosTable.productoId, ids))
        await tx.delete(ProductoTable).where(and(
          inArray(ProductoTable.id, ids),
          eq(ProductoTable.restauranteId, restauranteId)
        ))
      })

      // La imagen se elimina sólo después de confirmar el borrado en DB. Así un
      // fallo de integridad no deja un producto existente con la imagen rota.
      await Promise.all(
        aEliminar.flatMap(p => [p.imagenUrl, ...leerImagenesExtra(p.imagenesExtra)])
          .filter((url): url is string => !!url)
          .map(deleteImage)
      )
    }

    return c.json({
      message: `${aEliminar.length} producto(s) eliminado(s)`,
      success: true,
      eliminados: aEliminar.length,
      bloqueados: bloqueados.map(p => p.nombre),
    }, 200)
  })

  // Quitar los productos de ejemplo de la tienda nueva (lib/productos-ejemplo-db.ts). Los que ya
  // se usaron en un pedido quedan desactivados, como en el borrado normal.
  .delete('/ejemplos', async (c) => {
    const restauranteId = (c as any).user.id
    const resultado = await quitarProductosEjemplo(drizzle(pool) as any, restauranteId)
    await Promise.all(resultado.imagenes.map(deleteImage))
    return c.json({ success: true, borrados: resultado.borrados, desactivados: resultado.desactivados }, 200)
  })

  .delete('/delete/:id', async (c) => {
    const db = drizzle(pool)
    const restauranteId = (c as any).user.id
    const id = Number(c.req.param('id'))

    const product = await db.select().from(ProductoTable).where(and(eq(ProductoTable.id, id), eq(ProductoTable.restauranteId, restauranteId)))
    if (!product || product.length === 0) {
      return c.json({ message: 'Producto no encontrado', success: false }, 404)
    }

    // Mantener la misma protección de historial que el borrado masivo. Aunque
    // algunas tablas actuales no tengan FK, el producto no debe desaparecer si
    // fue usado por cualquier tipo de pedido.
    const [items, itemsUnificados, itemsDelivery, itemsTakeaway] = await Promise.all([
      db.select({ id: ItemPedidoTable.id }).from(ItemPedidoTable).where(eq(ItemPedidoTable.productoId, id)).limit(1),
      db.select({ id: ItemPedidoUnificadoTable.id }).from(ItemPedidoUnificadoTable).where(eq(ItemPedidoUnificadoTable.productoId, id)).limit(1),
      db.select({ id: ItemPedidoDeliveryTable.id }).from(ItemPedidoDeliveryTable).where(eq(ItemPedidoDeliveryTable.productoId, id)).limit(1),
      db.select({ id: ItemPedidoTakeawayTable.id }).from(ItemPedidoTakeawayTable).where(eq(ItemPedidoTakeawayTable.productoId, id)).limit(1),
    ])

    if (items.length > 0 || itemsUnificados.length > 0 || itemsDelivery.length > 0 || itemsTakeaway.length > 0) {
      return c.json({
        message: 'No se puede eliminar el producto porque tiene pedidos asociados. Desactívalo en su lugar.',
        success: false
      }, 400)
    }

    await db.transaction(async (tx) => {
      await tx.delete(EtiquetaTable).where(eq(EtiquetaTable.productoId, id))
      await tx.delete(ProductoIngredienteTable).where(eq(ProductoIngredienteTable.productoId, id))
      await tx.delete(ProductoAgregadoTable).where(eq(ProductoAgregadoTable.productoId, id))
      // Esta relación no tiene ON DELETE CASCADE. Omitirla era la causa de
      // ER_ROW_IS_REFERENCED_2 al borrar individualmente un producto con puntos.
      await tx.delete(ProductoPuntosTable).where(eq(ProductoPuntosTable.productoId, id))
      await tx.delete(ProductoTable).where(and(eq(ProductoTable.id, id), eq(ProductoTable.restauranteId, restauranteId)))
    })

    await Promise.all([product[0].imagenUrl, ...leerImagenesExtra(product[0].imagenesExtra)]
      .filter((url): url is string => !!url)
      .map(deleteImage))

    return c.json({ message: 'Producto eliminado correctamente', success: true, data: product }, 200)
  })

export { productoRoute }
