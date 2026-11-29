-- Costo de canje por variante. Aplicar antes de desplegar el backend.
-- NULL (el valor de todas las filas existentes) = la variante cuesta lo mismo que el producto
-- en `producto_puntos.puntos_necesarios`, así que los canjes actuales no cambian.
-- 0 = esa variante no se puede canjear; > 0 = costo propio de la variante.
ALTER TABLE variante_producto
  ADD COLUMN puntos_necesarios INT NULL DEFAULT NULL AFTER activo;
