-- «Coordinar el envío»: pedidos de delivery fuera de las zonas pero en la misma ciudad.
-- Con la opción prendida, una dirección que no cae en ninguna zona y está a menos de
-- `envio_coordinar_radio_km` del local se acepta con envío $0 y el pedido queda marcado
-- para que el local acuerde el precio por WhatsApp. Apagado para todos los locales existentes.
--
-- Aplicar antes de desplegar el backend que lee las columnas.
ALTER TABLE restaurante
  ADD COLUMN envio_coordinar_fuera_zona BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN envio_coordinar_radio_km INT NOT NULL DEFAULT 15;

ALTER TABLE pedido_unificado
  ADD COLUMN envio_a_coordinar BOOLEAN NOT NULL DEFAULT FALSE;
