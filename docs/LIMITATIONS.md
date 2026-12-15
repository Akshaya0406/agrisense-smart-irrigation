# Remaining limitations (please read before presenting)

1. **Model data is simulated.** Random Forest, Gradient Boosting and LSTM are trained and tested on a labelled synthetic simulation. Their scores (R2 0.42-0.56 on the simulation's test split) are not real-world accuracy, and are only moderate. The models are advisory; the FAO-56 water-balance safety layer decides.
2. **Real-data training is rule-labelled.** Saved readings have no measured "correct amount of water", so labels for them come from the same safety rules. Until farmers record real outcomes, real-world validation is not possible. Real rows are used only with at least 300 daily rows and `--include-real`.
3. **LSTM at prediction time** needs the previous consecutive daily records of the field (14 days on the shipped model). Days are summarised from saved readings; forecast rain for past days and day-level Tmax/Tmin are often unavailable and are filled with training medians. Without enough history the tree model is used and the response says so.
4. **LSTM is a NumPy implementation** (chosen so it works without PyTorch/TensorFlow). It is small (hidden size 24) and slower than a GPU framework on large data.
5. **Confirmation is a farmer decision, not a pump command.** AgriSense does not control pumps or verify irrigation; "done" is the farmer's own report.
6. **Weather and place search** need `OPENWEATHER_API_KEY`; without it, advice uses the safety calculation with a stated "weather unavailable" note and place search asks for coordinates.
7. **Pump flow** must be entered for running time; invalid or unrealistic flow is reported, not guessed.
8. **Simulated "test" readings** are saved to the field's history (marked "Test reading") and appear in charts; they are excluded from the training export. Delete test data before real use if needed.
9. **Translations:** existing English/Hindi/Kannada navigation labels work; new screens' body text is English (falls back safely). Needs a translator review before wider release.
10. **Not verified here:** real PostgreSQL migration, production `next build`, live weather/LLM calls, voice input, Windows. See `docs/TEST_REPORT.md`.
11. A previous model version (`v20261121-022608`) is kept for traceability only; it predates feature-order recording, so the service intentionally refuses to load it.
12. Only the first calendar day of the forecast is used for the training export's weather columns.
