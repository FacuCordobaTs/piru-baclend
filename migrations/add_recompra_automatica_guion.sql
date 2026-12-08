-- Piloto automático de Recompra: los mensajes que el dueño revisa (y edita) antes de activarlo.
-- Por día del plan, a qué clientes y con qué texto; el día que toca, entran primero con su texto.
--
-- ADITIVA: una columna nulable. Un plan sin guion se arma como siempre.
-- Aplicar ANTES de desplegar el backend que la lee (drizzle la selecciona con el resto).
--
-- Ver docs/CUSTOMERS_AND_GROWTH.md ("Recompra por tandas" → "Piloto automático").

ALTER TABLE `recompra_automatica`
  ADD COLUMN `guion` JSON NULL AFTER `ultimo_dia_armado`;
