-- Módulo incluido: Cocina (KDS), la pantalla de cocina con los pedidos en columnas.
-- Aditiva e idempotente: no toca pedidos, ni estados, ni la política de los locales Evolución
-- (para ellos es un módulo incluido más, que se activa desde Módulos).

-- Ítems que la cocina ya terminó. Vive aparte de `item_pedido_unificado` a propósito: la lista
-- de pedidos de todo el panel no lee esta tabla, así que una pantalla de cocina nunca puede
-- romper la operación de un local que no la usa. Borrar la fila = el ítem vuelve a pendiente.
CREATE TABLE IF NOT EXISTS `kds_item_listo` (
  `item_pedido_id` INT NOT NULL,
  `pedido_id` INT NOT NULL,
  `restaurante_id` INT NOT NULL,
  `listo_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`item_pedido_id`),
  KEY `idx_kds_item_listo_pedido` (`pedido_id`),
  KEY `idx_kds_item_listo_restaurante` (`restaurante_id`),
  CONSTRAINT `fk_kds_item_listo_item` FOREIGN KEY (`item_pedido_id`) REFERENCES `item_pedido_unificado` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_kds_item_listo_pedido` FOREIGN KEY (`pedido_id`) REFERENCES `pedido_unificado` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_kds_item_listo_restaurante` FOREIGN KEY (`restaurante_id`) REFERENCES `restaurante` (`id`) ON DELETE CASCADE
);

INSERT INTO `modulo`
  (`codigo`, `categoria_id`, `nombre`, `descripcion`, `tipo_modulo`, `precio_mensual`,
   `mensajes_utility_incluidos`, `mensajes_marketing_incluidos`, `estado_producto`,
   `activable`, `icono`, `orden`, `activo`)
SELECT 'kds', c.id, 'Pantalla de cocina (KDS)',
       'Los pedidos en columnas para la cocina: Nuevos, En preparación y Listos, con tiempos y arrastrar y soltar.',
       'incluido', 0.00, 0, 0, 'disponible', true, 'ChefHat', 7, true
FROM `categoria_modulo` c
WHERE c.codigo = 'operacion_administracion'
ON DUPLICATE KEY UPDATE
  `categoria_id` = VALUES(`categoria_id`), `nombre` = VALUES(`nombre`),
  `descripcion` = VALUES(`descripcion`), `tipo_modulo` = VALUES(`tipo_modulo`),
  `estado_producto` = VALUES(`estado_producto`), `activable` = VALUES(`activable`),
  `icono` = VALUES(`icono`), `orden` = VALUES(`orden`), `activo` = true;

-- Planes de tienda: va con el punto de venta (Esencial en adelante). Evolución no lista módulos:
-- resuelve con la política anterior, así que no se toca.
UPDATE `plan_tienda`
SET `modulos` = JSON_ARRAY_APPEND(`modulos`, '$', 'kds')
WHERE `codigo` IN ('esencial', 'impulso', 'escala')
  AND NOT JSON_CONTAINS(`modulos`, JSON_QUOTE('kds'));

-- Verificación:
-- SELECT codigo, estado_producto, activable FROM modulo WHERE codigo = 'kds';
-- SELECT codigo, JSON_CONTAINS(modulos, JSON_QUOTE('kds')) FROM plan_tienda;
