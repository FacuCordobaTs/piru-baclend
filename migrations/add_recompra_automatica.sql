-- Recompra en piloto automático: el dueño elige N mensajes por día durante D días y cada día se
-- arma sola la tanda del día, que sale por el WhatsApp vinculado repartida en el día.
--
-- ADITIVA: tabla nueva y una columna nulable en `recompra_tanda`. El backend viejo la ignora.
--
-- Ver docs/CUSTOMERS_AND_GROWTH.md ("Recompra por tandas" → "Piloto automático").

CREATE TABLE IF NOT EXISTS `recompra_automatica` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `restaurante_id` INT NOT NULL,
  `alcance` ENUM('todo','local','sucursal') NOT NULL,
  `sucursal_id` INT NULL,
  `numero_envio` VARCHAR(50) NULL,
  `por_dia` INT NOT NULL,
  `dias` INT NOT NULL,
  `presupuesto_por_dia` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `inicio` VARCHAR(10) NOT NULL,
  `ultimo_dia_armado` VARCHAR(10) NULL,
  `estado` ENUM('activa','pausada','terminada') NOT NULL DEFAULT 'activa',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_recompra_automatica_estado` (`estado`),
  KEY `idx_recompra_automatica_rest` (`restaurante_id`, `created_at`),
  CONSTRAINT `fk_recompra_automatica_restaurante` FOREIGN KEY (`restaurante_id`) REFERENCES `restaurante` (`id`),
  CONSTRAINT `fk_recompra_automatica_sucursal` FOREIGN KEY (`sucursal_id`) REFERENCES `sucursal` (`id`) ON DELETE SET NULL
);

ALTER TABLE `recompra_tanda`
  ADD COLUMN `automatica_id` INT NULL AFTER `envio_vinculado_at`,
  ADD KEY `idx_recompra_tanda_automatica` (`automatica_id`);
