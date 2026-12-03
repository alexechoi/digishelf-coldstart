import unittest
from cleanup import obsolete_images

class CleanupTest(unittest.TestCase):
    def test_only_old_unused_digishelf_release_tags_are_removed(self):
        current,previous,old,used=('a'*40,'b'*40,'c'*40,'d'*40)
        images=[{'Repository':repo,'Tag':tag} for repo in ('digishelf-api','digishelf-web','other-app') for tag in (current,previous,old,used,'latest','<none>')]
        plan=obsolete_images(images,{current,previous},{'digishelf-api:'+used})
        self.assertEqual(plan,sorted(['digishelf-api:'+old,'digishelf-web:'+old,'digishelf-web:'+used]))
    def test_missing_or_untrusted_protected_refs_refuse_cleanup(self):
        for refs in (set(),{'../data'},{'latest'},{'a'*40,''}):
            with self.assertRaises(ValueError):obsolete_images([],refs,set())

if __name__=='__main__':unittest.main()
