import React, { useState, useEffect } from 'react'
import { X, Upload, Trash2 } from 'lucide-react'

const GalleryForm = ({ onSubmit, onCancel, initialData }) => {
  const [formData, setFormData] = useState({
    eventName: '',
    description: '',
    date: '',
    images: [], // This should always be an array of File objects
    isActive: true
  })
  const [imagePreviews, setImagePreviews] = useState([])
  const [existingImages, setExistingImages] = useState([])

  useEffect(() => {
    if (initialData) {
      setFormData({
        eventName: initialData.eventName || '',
        description: initialData.description || '',
        date: initialData.date ? new Date(initialData.date).toISOString().split('T')[0] : '',
        images: [], // Reset for new uploads
        isActive: initialData.isActive !== undefined ? initialData.isActive : true
      })
      if (initialData.images && initialData.images.length > 0) {
        setExistingImages(initialData.images)
        setImagePreviews(initialData.images.map(img => img.url))
      } else {
        setExistingImages([])
        setImagePreviews([])
      }
    } else {
      setExistingImages([])
      setImagePreviews([])
    }
  }, [initialData])

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target
    setFormData({
      ...formData,
      [name]: type === 'checkbox' ? checked : value
    })
  }

  const handleFileChange = (e) => {
    const files = Array.from(e.target.files)

    if (formData.images.length + files.length > 4) {
      alert('Maximum 4 replacement photos allowed per event')
      e.target.value = ''
      return
    }

    const validFiles = files.filter(file => {
      if (!['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(file.type)) {
        alert(`File ${file.name} is not a supported photo. Use JPEG, PNG, GIF or WebP.`)
        return false
      }
      if (file.size > 50 * 1024 * 1024) {
        alert(`File ${file.name} is too large. Maximum source size is 50 MiB.`)
        return false
      }
      return true
    })

    if (validFiles.length === 0) {
      e.target.value = ''
      return
    }

    const newImages = [...formData.images, ...validFiles]
    setFormData({
      ...formData,
      images: newImages
    })

    const newPreviews = validFiles.map(file => URL.createObjectURL(file))
    const currentPreviews = formData.images.length > 0 ? imagePreviews : []
    setImagePreviews([...currentPreviews, ...newPreviews])
    e.target.value = ''
  }

  const removeImage = (index) => {
    const newImages = [...formData.images]
    newImages.splice(index, 1)
    setFormData({ ...formData, images: newImages })
    if (newImages.length === 0) {
      setImagePreviews(existingImages.map(img => img.url))
    } else {
      const newPreviews = [...imagePreviews]
      newPreviews.splice(index, 1)
      setImagePreviews(newPreviews)
    }
  }

  const handleSubmit = (e) => {
    e.preventDefault()

    if (formData.images.length === 0 && existingImages.length === 0) {
      alert('Please upload at least one image')
      return
    }

    const submitData = {
      ...formData,
      images: formData.images.filter(img => img instanceof File)
    }
    onSubmit(submitData)
  }

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
      <div className="flex justify-between items-center mb-4">
        <h2 className="text-lg font-semibold text-gray-800">
          {initialData ? 'Edit Gallery Event' : 'Add Gallery Event'}
        </h2>
        <button onClick={onCancel} className="p-2 hover:bg-gray-100 rounded-lg">
          <X size={20} />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Event Name *</label>
          <input
            type="text"
            name="eventName"
            value={formData.eventName}
            onChange={handleChange}
            required
            placeholder="e.g., Annual Sports Day 2026"
            className="w-full px-3 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-maroon-500 focus:border-transparent"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Description</label>
          <textarea
            name="description"
            value={formData.description}
            onChange={handleChange}
            rows="2"
            placeholder="Brief description of the event (optional)"
            className="w-full px-3 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-maroon-500 focus:border-transparent resize-none"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Event Date</label>
          <input
            type="date"
            name="date"
            value={formData.date}
            onChange={handleChange}
            className="w-full px-3 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-maroon-500 focus:border-transparent"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Photos (Max 4)</label>
          <div className="flex items-center gap-4">
            <label className="cursor-pointer">
              <div className={`flex items-center gap-2 px-4 py-2 border-2 border-dashed border-gray-300 rounded-lg hover:border-maroon-400 transition-colors ${formData.images.length >= 4 ? 'opacity-50 cursor-not-allowed' : ''}`}>
                <Upload size={18} className="text-gray-400" />
                <span className="text-sm text-gray-500">
                  {formData.images.length >= 4 ? 'Max 4 photos' : formData.images.length > 0 ? 'Add replacement photos' : 'Upload Photos'}
                </span>
              </div>
              <input
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp"
                onChange={handleFileChange}
                className="hidden"
                multiple
                disabled={formData.images.length >= 4}
              />
            </label>
            <span className="text-xs text-gray-400">
              {formData.images.length > 0 ? formData.images.length : existingImages.length}/4 photos
            </span>
          </div>
          <p className="text-xs text-gray-400 mt-1">
            Up to 4 JPEG, PNG, GIF or WebP photos, 50 MiB per source. Stored below 1 MB after compression.
            {existingImages.length > 0 && ' Selecting photos replaces the current set; no selection keeps it.'}
          </p>
        </div>

        {imagePreviews.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 bg-gray-50 rounded-lg border border-gray-200">
            {imagePreviews.map((preview, index) => (
              <div key={index} className="relative group">
                <img
                  src={preview}
                  alt={`Preview ${index + 1}`}
                  className="w-full h-24 object-cover rounded-lg shadow-sm"
                />
                {formData.images.length > 0 && (
                  <button
                    type="button"
                    onClick={() => removeImage(index)}
                    className="absolute top-1 right-1 p-1 bg-red-600 text-white rounded-full opacity-0 group-hover:opacity-100 transition-opacity hover:bg-red-700"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
                <span className="absolute bottom-1 left-1 text-[10px] bg-black/50 text-white px-1.5 py-0.5 rounded">
                  {index + 1}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              name="isActive"
              checked={formData.isActive}
              onChange={handleChange}
              className="w-4 h-4 text-maroon-600 rounded focus:ring-maroon-500"
            />
            <span className="text-sm text-gray-700">Active</span>
          </label>
        </div>

        <div className="flex justify-end gap-3 pt-4 border-t border-gray-100">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-2 bg-maroon-800 text-white rounded-lg hover:bg-maroon-700 transition-colors"
          >
            {initialData ? 'Update' : 'Add'} Event
          </button>
        </div>
      </form>
    </div>
  )
}

export default GalleryForm