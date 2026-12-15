# Legacy files (kept, not used)
These were produced by the earlier Week-3 attempt. They are kept for reference only.
Problems verified in them:
* `irrigation_volume_liters` has mean ~1,023,574 L and max 13,483,185 L per event (a unit error), which is the likely cause of the
  absurd pump run-times (hundreds of days).
* The target was a deterministic function of soil_moisture, target_fc and field_area; temperature/humidity/water_level had ~0 correlation with it
  (decorative features), and `moisture_deficit`/`target_fc` leaked the target.
* Timestamps run to 2027-09 (in the future) and the documentation still contains unrendered `{datetime.now()...}` placeholders.
* No trained model and no training script existed; only `preprocessor.joblib` (incompatible with the new feature set).
