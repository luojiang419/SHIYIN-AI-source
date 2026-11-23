import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from PIL import Image
from canvas_core.prompt_mentions import active_mentions, compile_mentions


class PromptMentionTests(unittest.TestCase):
    def test_final_order_counts_depth_and_deduplicates(self):
        refs=[{"url":"/source","role":"source"},{"url":"/depth","role":"control_map"},{"url":"/garment","role":"target_image"}]
        instruction="保留⟦ref:g⟧的颜色；光线参考⟦ref:s⟧；再参考⟦ref:g⟧"
        mentions=[{"id":"g","url":"/garment","name":"衣服"},{"id":"s","url":"/scene","name":"场景"}]
        prompt,result=compile_mentions(instruction,refs,mentions,instruction)
        self.assertIn("保留Image 3的颜色；光线参考Image 4；再参考Image 3",prompt)
        self.assertEqual([r["url"] for r in result],["/source","/depth","/garment","/scene"])
        self.assertEqual(refs[0]["role"],"source")

    def test_rebuilt_product_prompt_recovers_original_context(self):
        instruction="将⟦ref:g⟧的领口还原"
        prompt,refs=compile_mentions("重建的单品提示词",[{"url":"/new-base"}], [{"id":"g","url":"/old-garment","name":"原衣"}],instruction)
        self.assertIn("将Image 2的领口还原",prompt)
        self.assertEqual(refs[-1]["url"],"/old-garment")

    def test_invalid_and_unsupported_references_fail(self):
        for refs in [[],[{"id":"g","url":"blob:gone"}],[{"id":"g","url":"/v.mp4","kind":"video"}]]:
            with self.assertRaises(ValueError):
                active_mentions("⟦ref:g⟧",refs)
        with self.assertRaises(ValueError):
            compile_mentions("⟦ref:g⟧",[{"url":f"/{i}"} for i in range(20)],[{"id":"g","url":"/extra"}])

    def test_legacy_plain_text_is_unchanged(self):
        refs=[{"url":"/source"}]
        result,output=compile_mentions("图2和@人物是用户普通文本",refs,None)
        self.assertEqual(result,"图2和@人物是用户普通文本")
        self.assertIs(output,refs)


class PromptMentionIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import main
        cls.main=main

    def test_ecommerce_model_selection_counts_additional_mentions(self):
        main=self.main
        with tempfile.TemporaryDirectory() as directory:
            image=Path(directory)/"test.png";Image.new('RGB',(80,100),'white').save(image)
            payload=main.EcommerceTaskRequest(operation="universal", inputs=[{"url":"/source.png","role":"subject","reference_type":"subject","reference_id":"source"}],options={"generation_style":"standard_product","instruction":"参考⟦ref:g⟧和⟦ref:s⟧","instruction_mentions":[{"id":"g","url":"/garment.png"},{"id":"s","url":"/scene.png"}]},count=1)
            route={"provider_id":"demo","model":"demo","max_reference_images":2}
            with (patch.object(main,'output_file_from_url',return_value=str(image)),patch.object(main,'configured_ecommerce_providers',return_value=[]),patch.object(main,'build_ecommerce_model_catalog',return_value=[]),patch.object(main,'ecommerce_route_candidates',return_value=[route])):
                with self.assertRaises(main.HTTPException) as error:
                    main.prepare_ecommerce_request(payload)
                self.assertIn("3",str(error.exception.detail))

    def test_batch_real_request_attaches_mentions_in_actual_order(self):
        main=self.main
        with tempfile.TemporaryDirectory() as directory:
            image=Path(directory)/"test.png";Image.new('RGB',(80,100),'white').save(image)
            inputs={role:{"url":f"/{role}.png","kind":"image"} for role in ('pose_reference','control_map','target_image','model_subject','scene','fabric_detail')}
            scenario=main.pose_replicate_scenario_id(True,True)
            payload=main.PoseReplicateTaskRequest(mode='skeleton', inputs=inputs,user_instruction="保留⟦ref:g⟧颜色，参考⟦ref:x⟧光线",instruction_mentions=[{"id":"g","url":"/target_image.png","name":"服装"},{"id":"x","url":"/extra.png","name":"额外图片"}],generation={"provider_id":"demo","model":"demo","aspect_ratio":"4:5"},prompt_policy={"custom_template":"{{user_instruction}}","custom_template_key":f"skeleton:{scenario}"})
            captured=[]
            async def submit(request):
                captured.append(request)
                return {"task_id":"mention-contract-test"}
            with (patch.object(main,'output_file_from_url',return_value=str(image)),patch.object(main,'resolve_image_generation_selection',return_value={"provider_id":"demo","model":"demo"}),patch.object(main,'create_canvas_image_task',new=AsyncMock(side_effect=submit))):
                asyncio.run(main.create_pose_replicate_task(payload))
            self.assertEqual(len(captured),1)
            request=captured[0]
            self.assertIn('保留Image 4颜色，参考Image 7光线',request.prompt)
            self.assertNotIn('⟦ref:',request.prompt)
            self.assertEqual([ref.url for ref in request.reference_images],['/model_subject.png','/pose_reference.png','/control_map.png','/target_image.png','/scene.png','/fabric_detail.png','/extra.png'])
            self.assertEqual(request.prompt_context['submitted_reference_order'][-1]['index'],7)

    def test_ecommerce_final_dispatch_uses_post_depth_reference_indices(self):
        main=self.main
        instruction='使用⟦ref:g⟧；结合⟦ref:x⟧'
        primary=[{'url':'/source','role':'source'},{'url':'/garment','role':'upper_garment'}]
        final=[primary[0],{'url':'/depth','role':'control_map'},primary[1]]
        snapshot={'operation':'pose_transfer','mode':'standard','options':{'instruction':instruction,'instruction_mentions':[{'id':'g','url':'/garment'},{'id':'x','url':'/extra'}]},'inputs':primary,'prompt':instruction,'route_candidates':[{'provider_id':'demo','model':'demo'}],'size':'1024x1024','quality':'high','count':1}
        executor=AsyncMock(side_effect=RuntimeError('contract captured; no provider request'))
        with (patch.object(main,'update_ecommerce_task'),patch.object(main,'enrich_ecommerce_snapshot_with_garment_analysis',new=AsyncMock(return_value=(snapshot,None))),patch.object(main,'enrich_ecommerce_snapshot_with_universal_analysis',new=AsyncMock(return_value=(snapshot,None))),patch.object(main,'prepare_universal_pose_depth',new=AsyncMock(return_value=(final,instruction,{}))),patch.object(main,'prepare_pose_calibration_evidence',new=AsyncMock(return_value=(final,instruction,{}))),patch.object(main,'prepare_universal_product_anchor',new=AsyncMock(return_value=(final,instruction,{}))),patch.object(main,'execute_ai_image_batch',new=executor)):
            asyncio.run(main.execute_ecommerce_task('test-task',snapshot))
        self.assertEqual(executor.await_count,1)
        request=executor.await_args.kwargs
        self.assertIn('使用Image 3；结合Image 4',request['prompt'])
        self.assertEqual([ref['url'] for ref in request['references']],['/source','/depth','/garment','/extra'])


if __name__=='__main__':
    unittest.main()
