
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const axios = require('axios');
require('dotenv').config();

const app = express();

// Middleware
app.use(cors({ origin: process.env.FRONTEND_URL || 'http://localhost:3000' }));
app.use(express.json());

// MongoDB connection
mongoose
  .connect(process.env.MONGODB_URI, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  })
  .then(() => console.log('✅ Connected to MongoDB'))
  .catch(err => console.error('❌ MongoDB connection error:', err));

// User schema and model
const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, trim: true, lowercase: true },
  password: { type: String, required: true, minlength: 8 },
  credits: { type: Number, default: 10 },
  hasRedeemedCode: { type: Boolean, default: false },
});
const Username1 = mongoose.model('Username1', userSchema);

// Blog schema and model
const blogSchema = new mongoose.Schema({
  prompt: { type: String, required: true, trim: true },
  tone: { type: String, enum: ['formal', 'casual', 'neutral', 'Friendly', 'Professional'], default: 'neutral' },
  category: { type: String, enum: ['tech', 'lifestyle', 'education', 'general', 'Health', 'Finance'], default: 'general' },
  language: { type: String, enum: ['English', 'Spanish', 'French', 'Hindi', 'Bengali'], default: 'English' },
  generatedText: { type: String, required: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  createdAt: { type: Date, default: Date.now },
});
const Blog = mongoose.model('Blog', blogSchema);

// JWT middleware
const authenticateToken = (req, res, next) => {
  const token = req.headers['authorization']?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'Authentication token required' });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (error) {
    console.error('Token error:', error);
    res.status(403).json({ message: 'Invalid or expired token' });
  }
};

// Register route
app.post('/register', async (req, res) => {
  const { email, password } = req.body;
  console.log('Register attempt:', { email, password });

  if (!email || !password || password.length < 8) {
    return res.status(400).json({ message: 'Email and password (8+ characters) are required' });
  }

  try {
    const existingUser = await Username1.findOne({ email });
    if (existingUser) return res.status(409).json({ message: 'Email already exists' });

    const hashedPassword = await bcrypt.hash(password, 10);
    const newUser = new Username1({ email, password: hashedPassword, credits: 10 });
    await newUser.save();
    console.log('User saved:', newUser);

    const token = jwt.sign({ email: newUser.email }, process.env.JWT_SECRET, { expiresIn: '1h' });
    res.status(201).json({ message: 'User registered', token, credits: newUser.credits });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Login route
app.post('/login', async (req, res) => {
  const { email, password } = req.body;
  console.log('Login attempt:', { email, password });

  try {
    const user = await Username1.findOne({ email });
    if (!user) return res.status(401).json({ message: 'Invalid credentials' });

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) return res.status(401).json({ message: 'Invalid credentials' });

    const token = jwt.sign({ email: user.email }, process.env.JWT_SECRET, { expiresIn: '1h' });
    res.status(200).json({ message: 'Login successful', token, credits: user.credits });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Credits route
app.get('/credits', authenticateToken, async (req, res) => {
  try {
    const user = await Username1.findOne({ email: req.user.email });
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.status(200).json({ credits: user.credits });
  } catch (error) {
    console.error('Credits error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Redeem code route
app.post('/redeem', authenticateToken, async (req, res) => {
  const { code } = req.body;
  if (!code || code !== 'REDEEM10') return res.status(400).json({ message: 'Invalid code' });

  try {
    const user = await Username1.findOne({ email: req.user.email });
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.hasRedeemedCode) return res.status(400).json({ message: 'Code already used' });

    user.credits += 10;
    user.hasRedeemedCode = true;
    await user.save();

    res.status(200).json({ message: 'Code redeemed', credits: user.credits });
  } catch (error) {
    console.error('Redeem error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Blog generation with retry
app.post('/generate', authenticateToken, async (req, res) => {
  const { prompt, tone, category, language } = req.body;
  if (!prompt || !tone || !category || !language) {
    return res.status(400).json({ message: 'All fields are required' });
  }

  try {
    const user = await Username1.findOne({ email: req.user.email });
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.credits < 1) return res.status(403).json({ message: 'Insufficient credits' });

    const finalPrompt = `Generate a ${category} blog in a ${tone} tone using the prompt: "${prompt}" in ${language}.`;

    // Retry logic for Gemini API
    let attempts = 0;
    const maxAttempts = 3;
    while (attempts < maxAttempts) {
      try {
        const geminiResponse = await axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
          { contents: [{ parts: [{ text: finalPrompt }] }] },
          { headers: { 'Content-Type': 'application/json' } }
        );

        const text = geminiResponse.data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) return res.status(500).json({ message: 'No content returned from Gemini API' });

        user.credits -= 1;
        await user.save();

        const newBlog = new Blog({ prompt, tone, category, language, generatedText: text, email: req.user.email });
        await newBlog.save();

        return res.status(200).json({ generatedText: text, credits: user.credits });
      } catch (error) {
        attempts++;
        if (error.response?.status === 503 && attempts < maxAttempts) {
          console.log(`Retrying Gemini API (attempt ${attempts + 1}/${maxAttempts})...`);
          await new Promise(resolve => setTimeout(resolve, 1000 * attempts)); // Exponential backoff
          continue;
        }
        throw error;
      }
    }
  } catch (error) {
    console.error('Generate error:', error.response?.data || error.message);
    if (error.response?.status === 503) {
      return res.status(503).json({ message: 'Gemini API is temporarily unavailable. Please try again later.' });
    }
    res.status(500).json({ message: 'Failed to generate blog', error: error.message });
  }
});

// Get blogs
app.get('/blogs', authenticateToken, async (req, res) => {
  try {
    const blogs = await Blog.find({ email: req.user.email }).sort({ createdAt: -1 });
    const user = await Username1.findOne({ email: req.user.email });
    res.status(200).json({ blogs, credits: user.credits });
  } catch (error) {
    console.error('Get blogs error:', error);
    res.status(500).json({ message: 'Failed to fetch blogs', error: error.message });
  }
});

// Delete blog
app.delete('/blogs/:id', authenticateToken, async (req, res) => {
  try {
    const blog = await Blog.findOne({ _id: req.params.id, email: req.user.email });
    if (!blog) return res.status(404).json({ message: 'Blog not found' });

    await Blog.deleteOne({ _id: req.params.id });
    res.status(200).json({ message: 'Blog deleted' });
  } catch (error) {
    console.error('Delete blog error:', error);
    res.status(500).json({ message: 'Failed to delete blog', error: error.message });
  }
});

// Start server
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`🚀 Server running on http://localhost:${PORT}`));
