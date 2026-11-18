console.log('=== BACKEND DEBUG ===');

try {
  console.log('1. Checking dependencies...');
  require('express');
  console.log('   ✅ express ok');
  
  require('mongoose');
  console.log('   ✅ mongoose ok');
  
  require('cors');
  console.log('   ✅ cors ok');
  
  require('dotenv');
  console.log('   ✅ dotenv ok');
  
  console.log('\n2. Loading .env...');
  require('dotenv').config();
  console.log('   MONGO_URI exists:', !!process.env.MONGO_URI);
  
  console.log('\n3. Testing route imports...');
  require('./routes/auth');
  console.log('   ✅ auth routes ok');
  
  require('./routes/schools');
  console.log('   ✅ schools routes ok');
  
  console.log('\n✅ All basic checks passed!');
  console.log('Now starting actual server...\n');
  
  require('./server');
} catch (err) {
  console.error('\n❌ ERROR:', err);
  process.exit(1);
}
