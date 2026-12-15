# Recent AgriSense replacements

This update is based on `AgriSense_Reviewed_Fixed.zip`.

## Field Monitoring
- The Field Monitoring page now requests readings separately for every field returned by the authenticated `/api/farms` endpoint.
- Each field has its own latest sensor values, timestamp, source, freshness label and 24-hour soil-moisture trend.
- A field with no readings displays its own empty state; readings are not combined across fields.
- The existing field selector and single-field dashboard remain available for the other pages.

## Farming Assistant
- The assistant can now be opened and used even when no field is selected or registered.
- General local guidance covers common questions about pests, diseases, fertilizer, seeds, soil, irrigation, weather, harvesting, livestock and equipment.
- When a field is selected, the assistant can explain that field's latest saved sensor reading, sensor status and latest saved irrigation recommendation.
- The optional language-model call remains optional. If the provider is unconfigured, unavailable or returns an error such as HTTP 429 due to exhausted credits, the local guidance fallback continues to answer.
- The assistant does not create or recalculate irrigation schedules. The saved water-balance/safety recommendation remains authoritative.

## REST sensor ingestion
- Existing REST ingestion routes and the `X-Sensor-Key` device-authentication contract are retained.
- Use the device key shown once during field registration. Do not put the key in a public repository or share it in screenshots.

## Validation performed for this archive
- Node syntax checks passed for the changed backend controller and changed frontend JavaScript files.
- A full Next.js production build was not run in this packaging environment because project dependencies are not installed here. Run `npm install` in the project folder before `npm run build` on the development machine.
