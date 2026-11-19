def example_analysis():
    return {
        "summary": "柔窗光与暖灰色布景",
        "artistic": {
            "composition": {"type": "留白", "subject_ratio": "60%", "notes": "右侧留白"},
            "color": {"palette": [{"hex": "#C9A27E", "role": "主色", "ratio": 0.35}],
                      "temperature": "暖", "saturation": "低", "contrast": "中"},
            "lighting": {"type": "柔光", "direction": "侧光", "quality": "柔和", "shadow": "自然过渡"},
            "mood": ["平静"], "aesthetic_school": ["极简主义"],
        },
        "technical": {
            "camera": {"shot": "近景", "angle": "平视", "focal_length": "未知", "depth_of_field": "浅"},
            "image_quality": {"sharpness": "适中", "grain": "轻微", "retouch": ""},
            "post_processing": {"grading": "暖灰", "film_emulation": ""},
        },
        "style": {"tags": ["暖灰"], "era_culture": "当代", "materials_textures": ["亚麻"], "references": []},
        "commerce": {
            "product_presentation": "完整商品", "model_pose": "", "scene_props": ["布景"],
            "text_layout": {"has_text": False, "area_ratio": 0}, "target_channels": ["商品主图"],
            "target_audience_hint": "待验证",
        },
        "generation": {
            "positive_core": "暖灰布景与柔和窗光", "keywords": [{"text": "window light", "weight": 1.2}],
            "negative": "高饱和背景", "recommended": {"models": [], "aspect_ratios": ["3:4"], "quality": "high"},
            "reference_usage": "仅色调和光线",
        },
        "consistency": {"common_traits": ["柔光"], "variance": [], "confidence": 0.85},
    }
