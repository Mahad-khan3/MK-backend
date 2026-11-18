console.log('Testing minimal server...');
const express = require('express');
const app = express();

app.get('/', (req, res) => {
  res.send('Server is working! 🚀');
});

const PORT = 5000;
app.listen(PORT, () => {
  console.log(`✅ Minimal server running on http://localhost:${PORT}`);
});
