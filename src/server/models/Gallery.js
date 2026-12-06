import mongoose from 'mongoose'

const gallerySchema = new mongoose.Schema({
  eventName: { type: String, required: true, trim: true },
  description: { type: String, trim: true },
  images: [{
    url: String,
    caption: String,
    size: { type: Number, min: 1, max: 999999 }
  }],
  date: { type: Date, default: Date.now },
  isActive: { type: Boolean, default: true }
}, { timestamps: true })

const Gallery = mongoose.models.Gallery || mongoose.model('Gallery', gallerySchema)
export default Gallery
