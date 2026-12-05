ALTER TABLE producto
  ADD COLUMN titulos_variantes_extra JSON NULL AFTER titulo_variantes_secundarias;

ALTER TABLE item_pedido_unificado
  ADD COLUMN variantes_extra JSON NULL AFTER variante_secundaria_nombre;
