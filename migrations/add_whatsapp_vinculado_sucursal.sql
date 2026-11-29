-- WhatsApp vinculado por sucursal: una línea por cada número al que la tienda manda los pedidos.
--
-- ADITIVA. Va después de add_whatsapp_vinculado.sql.
--   whatsapp_vinculado.sucursal_id   0 = línea principal del local (sucursales sin WhatsApp propio
--                                    y locales sin sucursales); N = la sucursal N con WhatsApp propio.
--                                    La clave pasa a ser (restaurante_id, sucursal_id). Las filas
--                                    existentes quedan como línea principal (0), que es lo que eran.
--   recompra_tanda_mensaje.vinculado_sucursal_id   desde qué línea salió un mensaje 'vinculado'
--                                    (el tope diario se cuenta por línea). NULL en los anteriores:
--                                    cuentan para la línea principal.
--
-- Orden: aplicar antes del backend nuevo. El backend viejo sigue funcionando con este esquema
-- (inserta con sucursal_id = 0 por defecto). Ver docs/WHATSAPP_AND_PAYMENTS.md ("WhatsApp vinculado").

ALTER TABLE `whatsapp_vinculado`
  ADD COLUMN `sucursal_id` INT NOT NULL DEFAULT 0 AFTER `restaurante_id`,
  DROP PRIMARY KEY,
  ADD PRIMARY KEY (`restaurante_id`, `sucursal_id`);

ALTER TABLE `recompra_tanda_mensaje`
  ADD COLUMN `vinculado_sucursal_id` INT NULL;
