# AgriSense Agricultural Irrigation Dataset Documentation

## 1. Overview
- **Dataset Title**: AgriSense Smart Irrigation Telemetry & Predictive Dataset
- **Created**: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}
- **Total Records**: {len(df):,}
- **Train Split (70%)**: {len(train_df):,} records
- **Validation Split (15%)**: {len(val_df):,} records
- **Test Split (15%)**: {len(test_df):,} records
- **Split Methodology**: Chronological split (prevents time-series future data leakage)

## 2. Feature Definitions
| Feature Name | Type | Unit | Description |
|---|---|---|---|
| `timestamp` | Datetime | ISO 8601 | Observation timestamp |
| `crop` | Categorical | Text | Crop species (Rice, Wheat, Cotton, Maize, Tomato, Sugarcane, etc.) |
| `crop_growth_stage` | Categorical | Text | Growth cycle phase (Initial, Vegetative, Mid-Season, Late-Season) |
| `soil_type` | Categorical | Text | Soil classification (Clay, Sandy Loam, Black Cotton, Loamy, etc.) |
| `field_area` | Numeric | Acres | Cultivated field area |
| `soil_moisture` | Numeric | % | Volumetric soil moisture content from probe |
| `soil_temperature` | Numeric | °C | Soil temperature at root level |
| `air_temperature` | Numeric | °C | Ambient atmospheric temperature |
| `humidity` | Numeric | % | Relative humidity |
| `rainfall` | Numeric | mm | Precipitation recorded at current timestamp |
| `forecast_rain_prob` | Numeric | % | Weather forecast precipitation probability for next 24h |
| `forecast_rain_mm` | Numeric | mm | Expected rainfall depth from weather forecast |
| `water_level` | Numeric | % | Storage tank / irrigation reservoir level |
| `prev_irrigation_hours_ago` | Numeric | Hours | Elapsed time since last watering event |
| `historical_water_usage` | Numeric | Litres | Cumulative water applied in preceding 7 days |
| `moisture_deficit` | Engineered | % | Difference between crop Field Capacity and current soil moisture |
| `vapor_pressure_deficit_kpa` | Engineered | kPa | Evaporative demand driving crop transpiration |
| `rain_mitigation_factor` | Engineered | mm | Effective predicted precipitation reduction factor |

## 3. Target Variables & Ground Truth Determination
1. **`irrigation_volume_liters` (Regression Target)**:
   Calculated using standard FAO-56 Soil Moisture Deficit principles:
   $$V = \\frac{(\\text{Field Capacity} - \\text{Soil Moisture}) \\times \\text{Root Depth} \\times \\text{Area} - \\text{Effective Rain}}{\\text{Irrigation Efficiency}}$$
   Units: Litres (L)

2. **`irrigation_required` (Classification Target)**:
   - **0 (None)**: Moisture is above threshold or heavy rain is forecast.
   - **1 (Moderate)**: Moisture is below field capacity but above critical stress point.
   - **2 (Heavy)**: Soil moisture has reached wilting stress threshold; immediate watering required.

## 4. Ethical & Label Transparency Notice
This dataset combines actual telemetry records with an FAO-56 agronomic simulated distribution for initial training. Synthetic samples are clearly identified with `data_source: synthetic_agronomic_fao56` and are never misrepresented as hardware measurements.
