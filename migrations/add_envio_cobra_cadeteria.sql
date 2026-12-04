-- El envío lo cobra una cadetería externa directamente al cliente: la tienda no suma envío
-- al total y muestra "Lo cobra el cadete" en vez de "Gratis". Apagado para todos los locales existentes.
ALTER TABLE restaurante
  ADD COLUMN envio_cobra_cadeteria BOOLEAN NOT NULL DEFAULT FALSE;
